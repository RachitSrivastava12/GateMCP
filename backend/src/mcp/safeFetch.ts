import { lookup as dnsLookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import {
  canonicalizeIp,
  isPublicAddress,
  UnsafeUrlError,
  validateUpstreamUrl,
  type UrlPolicy,
} from './addressPolicy.js';
import { UpstreamError } from './upstreamError.js';

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** Resolves a host name to all of its addresses. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const systemResolver: Resolver = (hostname) =>
  dnsLookup(hostname, { all: true, order: 'verbatim' });

export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface SafeFetchOptions {
  policy: UrlPolicy;
  /** The only origin requests may go to; anything else is refused. */
  origin: string;
  /** Headers added to every request (upstream authentication). */
  headers?: Readonly<Record<string, string>>;
  /** Aborts in-flight requests and response bodies (the operation deadline). */
  signal: AbortSignal;
  /** Maximum time from sending a request to receiving response headers. */
  headersTimeoutMs: number;
  /** Maximum bytes in any single response body. */
  maxResponseBytes: number;
  resolve?: Resolver;
  /** Address check; replaceable only so tests can exercise address pinning. */
  isAllowedAddress?: (address: string) => boolean;
}

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new UpstreamError('TIMEOUT');
}

/** Rejects with the signal's reason if it aborts first. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

/** A lookup that ignores DNS and always returns the pre-validated address. */
export function pinnedLookup(address: string, family: 4 | 6): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

/**
 * A fetch implementation for upstream MCP traffic that enforces the SSRF
 * policy on every request:
 *
 * - The URL must be on the configured origin and pass validateUpstreamUrl.
 * - The host name is resolved once; if any resolved address is not public the
 *   request is refused, and the socket connects to the validated address
 *   itself (pinned via `lookup`), so a second DNS answer (DNS rebinding) is
 *   never used. TLS still verifies the certificate against the host name.
 * - Redirects are never followed; a 3xx response fails the request.
 * - Each request gets a fresh socket (no keep-alive pool).
 * - Response headers must arrive within headersTimeoutMs; the whole exchange,
 *   including reading the body, is bounded by `signal`; bodies larger than
 *   maxResponseBytes fail.
 */
export function createSafeFetch(options: SafeFetchOptions): FetchLike {
  const resolve = options.resolve ?? systemResolver;
  const isAllowed = options.isAllowedAddress ?? isPublicAddress;

  async function pickAddress(url: URL, devException: boolean): Promise<ResolvedAddress> {
    const literal = canonicalizeIp(url.hostname);
    if (literal) {
      if (!devException && !isAllowed(literal.address)) throw new UpstreamError('BLOCKED_ADDRESS');
      return literal;
    }
    if (devException) throw new UpstreamError('INVALID_URL'); // exceptions are IP literals only
    let addresses: ResolvedAddress[];
    try {
      addresses = await raceAbort(resolve(url.hostname), options.signal);
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      throw new UpstreamError('DNS_FAILURE');
    }
    const canonical = addresses.map((entry) => canonicalizeIp(entry.address));
    const first = canonical[0];
    if (!first) throw new UpstreamError('DNS_FAILURE');
    // Every answer must be acceptable, not just the one we pick: otherwise a
    // host could mix public and internal records.
    if (canonical.some((ip) => !ip || !isAllowed(ip.address))) {
      throw new UpstreamError('BLOCKED_ADDRESS');
    }
    return first;
  }

  return async (input, init = {}) => {
    const url = new URL(input instanceof URL ? input.href : input);
    if (url.origin !== options.origin) throw new UpstreamError('INVALID_URL');
    let devException: boolean;
    try {
      ({ devException } = validateUpstreamUrl(url, options.policy));
    } catch (error) {
      if (error instanceof UnsafeUrlError) throw new UpstreamError('INVALID_URL');
      throw error;
    }

    const signals = [options.signal, init.signal].filter((s): s is AbortSignal => s != null);
    const signal = AbortSignal.any(signals);
    if (signal.aborted) throw abortReason(signal);

    const target = await pickAddress(url, devException);
    const family = target.family === 6 ? 6 : 4;

    const body = init.body;
    if (body != null && typeof body !== 'string') {
      throw new TypeError('Only string request bodies are supported');
    }
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);
    headers.set('accept-encoding', 'identity');
    headers.delete('connection');
    headers.delete('host');
    const payload = body == null ? undefined : Buffer.from(body, 'utf8');
    if (payload) headers.set('content-length', String(payload.length));

    const transport = url.protocol === 'https:' ? https : http;
    return new Promise<Response>((resolvePromise, reject) => {
      let response: IncomingMessage | undefined;
      let settled = false;

      const fail = (error: Error) => {
        req.destroy(error);
        response?.destroy(error);
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      const onAbort = () => {
        fail(abortReason(signal));
      };
      const cleanup = () => {
        clearTimeout(headersTimer);
        signal.removeEventListener('abort', onAbort);
      };

      const req = transport.request(url, {
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers),
        agent: false,
        lookup: pinnedLookup(target.address, family),
      });
      const headersTimer = setTimeout(() => {
        fail(new UpstreamError('TIMEOUT'));
      }, options.headersTimeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });

      req.on('error', (error) => {
        cleanup();
        if (!settled) {
          settled = true;
          reject(error instanceof UpstreamError ? error : new UpstreamError('CONNECTION_FAILED'));
        }
      });

      req.on('response', (res) => {
        response = res;
        clearTimeout(headersTimer);
        res.on('close', cleanup);
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          fail(new UpstreamError('REDIRECT', status));
          return;
        }
        if (status < 200 || status > 599) {
          fail(new UpstreamError('PROTOCOL_ERROR', status));
          return;
        }
        const declaredLength = Number(res.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > options.maxResponseBytes) {
          fail(new UpstreamError('RESPONSE_TOO_LARGE', status));
          return;
        }

        const responseHeaders = new Headers();
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
          responseHeaders.append(res.rawHeaders[i] ?? '', res.rawHeaders[i + 1] ?? '');
        }

        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > options.maxResponseBytes) fail(new UpstreamError('RESPONSE_TOO_LARGE'));
        });
        const stream = NULL_BODY_STATUSES.has(status)
          ? null
          : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
        if (!stream) res.resume();
        settled = true;
        resolvePromise(
          new Response(stream, {
            status,
            statusText: res.statusMessage ?? '',
            headers: responseHeaders,
          }),
        );
      });

      req.end(payload);
    });
  };
}
