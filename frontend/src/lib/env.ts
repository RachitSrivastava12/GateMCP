export const DEFAULT_API_BASE_URL = 'http://localhost:4000';

/**
 * Validates the backend base URL. The value is public (it ships in the bundle),
 * so it must not carry credentials, and must be http(s) without query or hash.
 * A path prefix such as https://example.com/gatemcp is allowed.
 */
export function parseApiBaseUrl(raw: string | undefined): string {
  const value = raw?.trim() ?? '';
  if (value === '') return DEFAULT_API_BASE_URL;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('VITE_API_BASE_URL must be an absolute http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('VITE_API_BASE_URL must use http or https');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('VITE_API_BASE_URL must not contain credentials');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error('VITE_API_BASE_URL must not contain a query string or fragment');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
