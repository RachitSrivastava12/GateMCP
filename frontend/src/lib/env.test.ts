import { describe, expect, it } from 'vitest';
import { DEFAULT_API_BASE_URL, parseApiBaseUrl } from './env';

describe('parseApiBaseUrl', () => {
  it.each([undefined, '', '   '])('falls back to the default for %j', (value) => {
    expect(parseApiBaseUrl(value)).toBe(DEFAULT_API_BASE_URL);
  });

  it.each([
    ['http://localhost:4000', 'http://localhost:4000'],
    ['https://api.example.com/', 'https://api.example.com'],
    ['https://example.com/gatemcp//', 'https://example.com/gatemcp'],
  ])('normalizes %s', (value, expected) => {
    expect(parseApiBaseUrl(value)).toBe(expected);
  });

  it.each([
    ['localhost:4000', /absolute|http/],
    ['ftp://example.com', /http or https/],
    ['https://user:pass@example.com', /credentials/],
    ['https://example.com?key=1', /query/],
    ['https://example.com#x', /fragment/],
  ])('rejects %s', (value, message) => {
    expect(() => parseApiBaseUrl(value)).toThrow(message);
  });
});
