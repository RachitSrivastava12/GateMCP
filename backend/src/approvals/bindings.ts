import type { McpServer } from '../generated/prisma/client.js';
import { canonicalJson, sha256Hex } from '../lib/canonicalJson.js';

const b64 = (value: Uint8Array | null) =>
  value === null ? null : Buffer.from(value).toString('base64');

/**
 * SHA-256 of everything that decides where, and with which credential, a call
 * to this server is sent. Status, name, description and timestamps are not
 * part of it: status is checked separately, and the others do not change
 * what is executed.
 */
export function serverConfigurationHash(server: McpServer): string {
  return sha256Hex(
    canonicalJson({
      id: server.id,
      namespace: server.namespace,
      url: server.url,
      authType: server.authType,
      authHeaderName: server.authHeaderName,
      credentialKeyId: server.credentialKeyId,
      credentialCiphertext: b64(server.credentialCiphertext),
      credentialIv: b64(server.credentialIv),
      credentialAuthTag: b64(server.credentialAuthTag),
    }),
  );
}

/** SHA-256 of the canonical JSON of a tool's input schema, or null if it is not plain JSON. */
export function toolSchemaHash(inputSchema: Record<string, unknown>): string | null {
  try {
    return sha256Hex(canonicalJson(inputSchema));
  } catch {
    return null;
  }
}
