/**
 * Failure categories for outbound MCP requests. Messages are fixed strings
 * written here, never upstream-supplied text, so they cannot carry
 * credentials, headers or response content back to API clients or logs.
 */
export const UPSTREAM_ERRORS = {
  INVALID_URL: 'The upstream URL is not allowed',
  BLOCKED_ADDRESS: 'The upstream host resolves to a private or reserved address',
  DNS_FAILURE: 'The upstream host name could not be resolved',
  CONNECTION_FAILED: 'Could not connect to the upstream server',
  TIMEOUT: 'The upstream server did not respond in time',
  REDIRECT: 'The upstream server responded with a redirect, which is not followed',
  RESPONSE_TOO_LARGE: 'The upstream response exceeded the size limit',
  AUTH_REJECTED: 'The upstream server rejected the configured credentials',
  HTTP_ERROR: 'The upstream server returned an HTTP error',
  PROTOCOL_ERROR: 'The upstream server returned an invalid MCP response',
  TOO_MANY_PAGES: 'Tool discovery exceeded the page limit',
  REPEATED_CURSOR: 'Tool discovery stopped: the upstream server repeated a pagination cursor',
  TOO_MANY_TOOLS: 'Tool discovery exceeded the tool limit',
  CREDENTIAL_UNAVAILABLE: 'The stored credential could not be decrypted; re-enter it',
  TOOL_CALL_REJECTED: 'The upstream server rejected the tool call',
} as const;

export type UpstreamErrorCode = keyof typeof UPSTREAM_ERRORS;

export class UpstreamError extends Error {
  override readonly name = 'UpstreamError';

  constructor(
    readonly code: UpstreamErrorCode,
    /** Upstream HTTP status, when there was one. */
    readonly httpStatus?: number,
  ) {
    super(UPSTREAM_ERRORS[code]);
  }
}
