import { describe, expect, it } from 'vitest';
import { API_KEY_PREFIX, generateApiKey, hashApiKey } from '../src/security/apiKeys.js';

describe('generateApiKey', () => {
  it('creates a prefixed, high-entropy key with a matching hash', () => {
    const { key, hash, displayPrefix } = generateApiKey();

    expect(key.startsWith(API_KEY_PREFIX)).toBe(true);
    // 32 random bytes encode to 43 base64url characters.
    expect(key).toMatch(/^gmcp_[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashApiKey(key));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(key);
    expect(key.startsWith(displayPrefix)).toBe(true);
    expect(displayPrefix.length).toBeLessThan(key.length / 2);
  });

  it('produces unique keys', () => {
    const keys = new Set(Array.from({ length: 100 }, () => generateApiKey().key));
    expect(keys.size).toBe(100);
  });
});
