import { z } from 'zod';

export const serverIdParamsSchema = z.object({ id: z.uuid('Must be a UUID') });

const serverName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/,
    'May contain letters, digits, spaces, dots, hyphens and underscores',
  );

/** Matches the database constraint; "__" is reserved as the gateway separator. */
const namespace = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[a-z][a-z0-9_]*$/, 'Must start with a letter and contain only a-z, 0-9 and _')
  .refine((value) => !value.includes('__'), 'Must not contain "__"');

const description = z.string().trim().max(500).nullable();

/** Syntax only; the SSRF policy is applied by the service (and on every connection). */
const upstreamUrl = z.string().trim().min(1).max(2048);

/**
 * Header names an operator may not choose for CUSTOM_HEADER authentication:
 * hop-by-hop and framing headers, headers the MCP transport sets itself,
 * proxy/forwarding headers and browser-controlled headers.
 */
const FORBIDDEN_HEADER_NAMES = new Set([
  'accept',
  'accept-encoding',
  'authorization',
  'connection',
  'content-encoding',
  'content-length',
  'content-type',
  'cookie',
  'expect',
  'forwarded',
  'host',
  'keep-alive',
  'last-event-id',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
]);
const FORBIDDEN_HEADER_PREFIXES = ['mcp-', 'proxy-', 'sec-', 'x-forwarded-', 'x-real-ip'];

export const authHeaderName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9-]+$/, 'May contain only letters, digits and hyphens')
  .refine((value) => {
    const lower = value.toLowerCase();
    return (
      !FORBIDDEN_HEADER_NAMES.has(lower) &&
      !FORBIDDEN_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
    );
  }, 'This header name is reserved and cannot carry a credential');

/** Visible ASCII with inner spaces; no control characters (prevents header injection). */
export const credentialValue = z
  .string()
  .min(1)
  .max(4096)
  .regex(
    /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/,
    'Must be printable ASCII without line breaks',
  );

const authSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('NONE') }),
  z.strictObject({ type: z.literal('BEARER'), token: credentialValue }),
  z.strictObject({
    type: z.literal('CUSTOM_HEADER'),
    headerName: authHeaderName,
    value: credentialValue,
  }),
]);

export type AuthInput = z.infer<typeof authSchema>;

export const createServerBodySchema = z.strictObject({
  name: serverName,
  namespace,
  description: description.optional(),
  url: upstreamUrl,
  auth: authSchema.default({ type: 'NONE' }),
});

export const updateServerBodySchema = z
  .strictObject({
    name: serverName.optional(),
    description: description.optional(),
    url: upstreamUrl.optional(),
    /** Replaces the authentication settings, including the credential. */
    auth: authSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    error: 'Provide at least one field to update',
  });

export const listServersQuerySchema = z.strictObject({
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});
