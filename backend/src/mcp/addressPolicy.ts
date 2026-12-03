import { BlockList, isIP } from 'node:net';

/**
 * Outbound address policy for upstream MCP connections (SSRF protection).
 *
 * IPv4: everything is allowed except the IANA special-purpose ranges below.
 * IPv6: only global unicast (2000::/3) is allowed, minus its special-purpose
 * ranges; IPv4-mapped addresses (::ffff:a.b.c.d) are judged by the IPv4
 * address they embed. Every other IPv6 range (loopback, unspecified,
 * link-local, unique-local, multicast, NAT64, IPv4-compatible, ...) is blocked.
 */
const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT (also Alibaba Cloud metadata 100.100.100.200)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.31.196.0', 24], // AS112
  ['192.52.193.0', 24], // AMT
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['192.175.48.0', 24], // AS112
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, including broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}

const globalUnicastV6 = new BlockList();
globalUnicastV6.addSubnet('2000::', 3, 'ipv6');

const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ['2001::', 23], // IETF protocol assignments (Teredo, benchmarking, ORCHID, ...)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds arbitrary IPv4 addresses)
  ['3fff::', 20], // documentation
] as const) {
  blockedV6.addSubnet(network, prefix, 'ipv6');
}

const MAPPED_V4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/**
 * Canonical textual form of an IP address, or null if `value` is not one.
 * IPv4-mapped IPv6 addresses become plain IPv4. Zone identifiers are refused.
 */
export function canonicalizeIp(value: string): { address: string; family: 4 | 6 } | null {
  const bare = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  const family = isIP(bare);
  if (family === 4) {
    // Re-serialize through the URL parser, which normalizes IPv4 forms.
    return { address: new URL(`http://${bare}/`).hostname, family: 4 };
  }
  if (family !== 6 || bare.includes('%')) return null;
  // The WHATWG URL serializer produces the RFC 5952 canonical form, e.g.
  // ::ffff:127.0.0.1 -> ::ffff:7f00:1.
  const canonical = new URL(`http://[${bare}]/`).hostname.slice(1, -1);
  const mapped = MAPPED_V4.exec(canonical);
  if (mapped) {
    const high = Number.parseInt(mapped[1] ?? '0', 16);
    const low = Number.parseInt(mapped[2] ?? '0', 16);
    const address = [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
    return { address, family: 4 };
  }
  return { address: canonical, family: 6 };
}

/** True when an outbound connection to this IP address is permitted. */
export function isPublicAddress(value: string): boolean {
  const ip = canonicalizeIp(value);
  if (!ip) return false;
  if (ip.family === 4) return !blockedV4.check(ip.address, 'ipv4');
  return globalUnicastV6.check(ip.address, 'ipv6') && !blockedV6.check(ip.address, 'ipv6');
}

export class UnsafeUrlError extends Error {
  override readonly name = 'UnsafeUrlError';
}

export interface UrlPolicy {
  /** Exact loopback origins exempt from the policy (development only). */
  devLoopbackOrigins: readonly string[];
}

export interface ValidatedUrl {
  url: URL;
  /** True when the URL matched a development loopback exception. */
  devException: boolean;
}

const BLOCKED_HOSTNAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/;

/**
 * Static checks on an upstream URL, done at registration and again before
 * every connection: protocol, credentials, fragment and IP-literal hosts.
 * DNS names are resolved and checked at connection time (see safeFetch).
 */
export function validateUpstreamUrl(raw: string | URL, policy: UrlPolicy): ValidatedUrl {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('URL is not valid');
  }
  if (url.username !== '' || url.password !== '') {
    throw new UnsafeUrlError('URL must not contain credentials');
  }
  if (url.hash !== '') throw new UnsafeUrlError('URL must not contain a fragment');

  if (policy.devLoopbackOrigins.includes(url.origin)) {
    return { url, devException: true };
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('URL must use https');

  const hostname = url.hostname.toLowerCase();
  const literal = canonicalizeIp(hostname);
  if (literal) {
    if (!isPublicAddress(literal.address)) {
      throw new UnsafeUrlError('URL points to a private or reserved address');
    }
  } else if (!hostname.includes('.') || BLOCKED_HOSTNAMES.test(hostname.replace(/\.$/, ''))) {
    throw new UnsafeUrlError('URL host must be a public DNS name or address');
  }
  return { url, devException: false };
}
