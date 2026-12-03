import { randomUUID } from 'node:crypto';
import type { Database } from '../db/client.js';
import type { McpServer, McpServerStatus, Prisma } from '../generated/prisma/client.js';
import { HttpError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { isPrismaError } from '../lib/prismaErrors.js';
import { UnsafeUrlError, validateUpstreamUrl, type UrlPolicy } from '../mcp/addressPolicy.js';
import type {
  DiscoveredTool,
  DiscoveryResult,
  UpstreamConnector,
  UpstreamTarget,
} from '../mcp/upstreamClient.js';
import { UpstreamError } from '../mcp/upstreamError.js';
import {
  CredentialDecryptionError,
  type CredentialBinding,
  type CredentialCipher,
} from '../security/credentialCipher.js';
import type { AuthInput } from './schemas.js';

export interface ServerServiceDeps {
  db: Database;
  cipher: CredentialCipher;
  connector: UpstreamConnector;
  policy: UrlPolicy;
  logger: Logger;
}

/** Fields that may leave the server. Credential columns are never selected. */
const publicServerSelect = {
  id: true,
  name: true,
  namespace: true,
  description: true,
  url: true,
  status: true,
  authType: true,
  authHeaderName: true,
  credentialKeyId: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.McpServerSelect;

type ServerRow = Prisma.McpServerGetPayload<{ select: typeof publicServerSelect }>;

export interface PublicServer extends Omit<ServerRow, 'credentialKeyId'> {
  /** Whether an encrypted credential is stored. The credential itself is never returned. */
  hasCredential: boolean;
}

function toPublic(row: ServerRow): PublicServer {
  const { credentialKeyId, ...rest } = row;
  return { ...rest, hasCredential: credentialKeyId !== null };
}

const notFound = () => HttpError.notFound('MCP server not found');

function uniqueViolation(): HttpError {
  return HttpError.conflict(
    'An MCP server with this name or namespace already exists',
    'SERVER_TAKEN',
  );
}

function checkUrl(raw: string, policy: UrlPolicy): URL {
  try {
    return validateUpstreamUrl(raw, policy).url;
  } catch (error) {
    if (error instanceof UnsafeUrlError) {
      throw new HttpError(400, 'UNSAFE_URL', error.message, [
        { path: 'url', message: error.message },
      ]);
    }
    throw error;
  }
}

type CredentialColumns = Pick<
  McpServer,
  | 'authType'
  | 'authHeaderName'
  | 'credentialCiphertext'
  | 'credentialIv'
  | 'credentialAuthTag'
  | 'credentialKeyId'
>;

/** Encrypts the credential (if any) bound to this server's id, origin and auth scheme. */
function credentialColumns(
  cipher: CredentialCipher,
  serverId: string,
  origin: string,
  auth: AuthInput,
): CredentialColumns {
  if (auth.type === 'NONE') {
    return {
      authType: 'NONE',
      authHeaderName: null,
      credentialCiphertext: null,
      credentialIv: null,
      credentialAuthTag: null,
      credentialKeyId: null,
    };
  }
  const authHeaderName = auth.type === 'CUSTOM_HEADER' ? auth.headerName : null;
  const secret = auth.type === 'BEARER' ? auth.token : auth.value;
  const binding: CredentialBinding = { serverId, origin, authType: auth.type, authHeaderName };
  const encrypted = cipher.encrypt(secret, binding);
  return {
    authType: auth.type,
    authHeaderName,
    credentialCiphertext: Buffer.from(encrypted.ciphertext),
    credentialIv: Buffer.from(encrypted.iv),
    credentialAuthTag: Buffer.from(encrypted.authTag),
    credentialKeyId: encrypted.keyId,
  };
}

export async function createServer(
  deps: ServerServiceDeps,
  input: {
    name: string;
    namespace: string;
    description?: string | null | undefined;
    url: string;
    auth: AuthInput;
  },
): Promise<PublicServer> {
  const url = checkUrl(input.url, deps.policy);
  // The id is generated here so the credential can be bound to it before insert.
  const id = randomUUID();
  try {
    const row = await deps.db.mcpServer.create({
      data: {
        id,
        name: input.name,
        namespace: input.namespace,
        description: input.description ?? null,
        url: url.href,
        ...credentialColumns(deps.cipher, id, url.origin, input.auth),
      },
      select: publicServerSelect,
    });
    return toPublic(row);
  } catch (error) {
    if (isPrismaError(error, 'P2002')) throw uniqueViolation();
    throw error;
  }
}

export async function listServers(
  db: Database,
  filter: { status?: McpServerStatus | undefined },
): Promise<PublicServer[]> {
  const rows = await db.mcpServer.findMany({
    where: filter.status ? { status: filter.status } : {},
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: publicServerSelect,
  });
  return rows.map(toPublic);
}

export async function getServer(db: Database, id: string): Promise<PublicServer> {
  const row = await db.mcpServer.findUnique({ where: { id }, select: publicServerSelect });
  if (!row) throw notFound();
  return toPublic(row);
}

/**
 * Updates a server. Changing the URL to a different origin (scheme, host or
 * port) while a credential is stored is refused unless `auth` is supplied in
 * the same request, so an existing secret is never silently sent to a new
 * host. (The credential is also cryptographically bound to the origin, so a
 * stale one would fail to decrypt rather than be forwarded.) The update is
 * conditional on the row being unchanged since it was read.
 */
export async function updateServer(
  deps: ServerServiceDeps,
  id: string,
  body: {
    name?: string | undefined;
    description?: string | null | undefined;
    url?: string | undefined;
    auth?: AuthInput | undefined;
  },
): Promise<PublicServer> {
  const current = await deps.db.mcpServer.findUnique({
    where: { id },
    select: { url: true, authType: true, updatedAt: true },
  });
  if (!current) throw notFound();

  const nextUrl = body.url === undefined ? new URL(current.url) : checkUrl(body.url, deps.policy);
  const originChanged = nextUrl.origin !== new URL(current.url).origin;
  if (originChanged && current.authType !== 'NONE' && body.auth === undefined) {
    throw HttpError.conflict(
      'Changing the server to a different origin requires re-entering its authentication (auth)',
      'CREDENTIAL_REENTRY_REQUIRED',
    );
  }

  const data: Prisma.McpServerUpdateManyMutationInput = {
    ...(body.name !== undefined && { name: body.name }),
    ...(body.description !== undefined && { description: body.description }),
    ...(body.url !== undefined && { url: nextUrl.href }),
    ...(body.auth !== undefined && credentialColumns(deps.cipher, id, nextUrl.origin, body.auth)),
  };

  try {
    const { count } = await deps.db.mcpServer.updateMany({
      where: { id, updatedAt: current.updatedAt },
      data,
    });
    if (count === 0) {
      if ((await deps.db.mcpServer.count({ where: { id } })) === 0) throw notFound();
      throw HttpError.conflict('The server was modified concurrently; retry', 'UPDATE_CONFLICT');
    }
  } catch (error) {
    if (isPrismaError(error, 'P2002')) throw uniqueViolation();
    throw error;
  }
  return getServer(deps.db, id);
}

export async function setServerStatus(
  db: Database,
  id: string,
  status: McpServerStatus,
): Promise<PublicServer> {
  try {
    const row = await db.mcpServer.update({
      where: { id },
      data: { status },
      select: publicServerSelect,
    });
    return toPublic(row);
  } catch (error) {
    if (isPrismaError(error, 'P2025')) throw notFound();
    throw error;
  }
}

/**
 * Deletes a server. Its tool policies and approval requests are removed by
 * foreign-key cascades; audit entries keep the server name snapshot.
 */
export async function deleteServer(db: Database, id: string): Promise<void> {
  try {
    await db.mcpServer.delete({ where: { id } });
  } catch (error) {
    if (isPrismaError(error, 'P2025')) throw notFound();
    throw error;
  }
}

/** Builds the connection target, decrypting the credential in memory only. */
export function upstreamTarget(cipher: CredentialCipher, server: McpServer): UpstreamTarget {
  if (server.authType === 'NONE') return { url: server.url, headers: {} };
  if (
    !server.credentialCiphertext ||
    !server.credentialIv ||
    !server.credentialAuthTag ||
    !server.credentialKeyId
  ) {
    throw new UpstreamError('CREDENTIAL_UNAVAILABLE');
  }
  let secret: string;
  try {
    secret = cipher.decrypt(
      {
        ciphertext: server.credentialCiphertext,
        iv: server.credentialIv,
        authTag: server.credentialAuthTag,
        keyId: server.credentialKeyId,
      },
      {
        serverId: server.id,
        origin: new URL(server.url).origin,
        authType: server.authType,
        authHeaderName: server.authHeaderName,
      },
    );
  } catch (error) {
    if (error instanceof CredentialDecryptionError)
      throw new UpstreamError('CREDENTIAL_UNAVAILABLE');
    throw error;
  }
  const header =
    server.authType === 'BEARER'
      ? { name: 'Authorization', value: `Bearer ${secret}` }
      : { name: server.authHeaderName ?? '', value: secret };
  return { url: server.url, headers: { [header.name]: header.value } };
}

function upstreamHttpError(error: UpstreamError): HttpError {
  const status =
    error.code === 'TIMEOUT' ? 504 : error.code === 'CREDENTIAL_UNAVAILABLE' ? 409 : 502;
  return new HttpError(status, `UPSTREAM_${error.code}`, error.message);
}

/**
 * Connects to an active server and discovers its tools. Failures are logged
 * by code only: no URL query, header, credential or upstream text.
 */
async function discover(deps: ServerServiceDeps, id: string): Promise<DiscoveryResult> {
  const server = await deps.db.mcpServer.findUnique({ where: { id } });
  if (!server) throw notFound();
  if (server.status !== 'ACTIVE') {
    throw HttpError.conflict('The MCP server is disabled', 'SERVER_DISABLED');
  }
  try {
    return await deps.connector.discoverTools(upstreamTarget(deps.cipher, server));
  } catch (error) {
    const upstream =
      error instanceof UpstreamError ? error : new UpstreamError('CONNECTION_FAILED');
    deps.logger.warn('Upstream MCP request failed', {
      serverId: id,
      code: upstream.code,
      ...(upstream.httpStatus !== undefined && { upstreamStatus: upstream.httpStatus }),
    });
    throw upstream;
  }
}

export async function discoverServerTools(
  deps: ServerServiceDeps,
  id: string,
): Promise<{ tools: DiscoveredTool[]; latencyMs: number }> {
  try {
    const result = await discover(deps, id);
    return { tools: result.tools, latencyMs: result.latencyMs };
  } catch (error) {
    if (error instanceof UpstreamError) throw upstreamHttpError(error);
    throw error;
  }
}

export type ConnectionTestResult =
  | {
      ok: true;
      serverInfo: DiscoveryResult['serverInfo'];
      protocolVersion: string | undefined;
      toolCount: number;
      latencyMs: number;
    }
  | { ok: false; error: { code: string; message: string; upstreamStatus?: number } };

/** Like discovery, but reports upstream failures as a result instead of an HTTP error. */
export async function testServerConnection(
  deps: ServerServiceDeps,
  id: string,
): Promise<ConnectionTestResult> {
  try {
    const result = await discover(deps, id);
    return {
      ok: true,
      serverInfo: result.serverInfo,
      protocolVersion: result.protocolVersion,
      toolCount: result.tools.length,
      latencyMs: result.latencyMs,
    };
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    return {
      ok: false,
      error: {
        code: `UPSTREAM_${error.code}`,
        message: error.message,
        ...(error.httpStatus !== undefined && { upstreamStatus: error.httpStatus }),
      },
    };
  }
}
