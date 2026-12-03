import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CredentialDecryptionError,
  createCredentialCipher,
  type CredentialBinding,
  type EncryptedCredential,
} from '../src/security/credentialCipher.js';

const key = randomBytes(32);
const cipher = createCredentialCipher(key, 'v1');
const binding: CredentialBinding = {
  serverId: '00000000-0000-4000-8000-000000000001',
  origin: 'https://mcp.example.com',
  authType: 'BEARER',
  authHeaderName: null,
};
const SECRET = 'upstream-token-Zq8vN2pL';

function flip(bytes: Uint8Array, index = 0): Buffer {
  const copy = Buffer.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
}

describe('credential cipher (AES-256-GCM)', () => {
  it('round-trips and never contains the plaintext', () => {
    const encrypted = cipher.encrypt(SECRET, binding);
    expect(encrypted.iv).toHaveLength(12);
    expect(encrypted.authTag).toHaveLength(16);
    expect(encrypted.keyId).toBe('v1');
    expect(Buffer.from(encrypted.ciphertext).toString('utf8')).not.toContain(SECRET);
    expect(cipher.decrypt(encrypted, binding)).toBe(SECRET);
  });

  it('uses a fresh random IV for every encryption', () => {
    const ivs = new Set<string>();
    const ciphertexts = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const encrypted = cipher.encrypt(SECRET, binding);
      ivs.add(Buffer.from(encrypted.iv).toString('hex'));
      ciphertexts.add(Buffer.from(encrypted.ciphertext).toString('hex'));
    }
    expect(ivs.size).toBe(200);
    expect(ciphertexts.size).toBe(200);
  });

  it.each<[string, (e: EncryptedCredential) => EncryptedCredential]>([
    ['ciphertext', (e) => ({ ...e, ciphertext: flip(e.ciphertext) })],
    ['auth tag', (e) => ({ ...e, authTag: flip(e.authTag, 15) })],
    ['IV', (e) => ({ ...e, iv: flip(e.iv, 11) })],
    ['truncated tag', (e) => ({ ...e, authTag: e.authTag.subarray(0, 12) })],
    ['truncated ciphertext', (e) => ({ ...e, ciphertext: e.ciphertext.subarray(1) })],
  ])('rejects a tampered %s', (_label, tamper) => {
    const encrypted = cipher.encrypt(SECRET, binding);
    expect(() => cipher.decrypt(tamper(encrypted), binding)).toThrow(CredentialDecryptionError);
  });

  it('rejects decryption with a different key, even under the same key id', () => {
    const encrypted = cipher.encrypt(SECRET, binding);
    const other = createCredentialCipher(randomBytes(32), 'v1');
    expect(() => other.decrypt(encrypted, binding)).toThrow(CredentialDecryptionError);
  });

  it('rejects ciphertext labelled with another key id', () => {
    const encrypted = cipher.encrypt(SECRET, binding);
    const rotated = createCredentialCipher(key, 'v2');
    expect(() => rotated.decrypt(encrypted, binding)).toThrow(/different key/);
  });

  it.each<[string, Partial<CredentialBinding>]>([
    ['another server', { serverId: '00000000-0000-4000-8000-000000000002' }],
    ['another origin', { origin: 'https://evil.example.net' }],
    ['another port', { origin: 'https://mcp.example.com:8443' }],
    ['another auth type', { authType: 'CUSTOM_HEADER', authHeaderName: 'X-Api-Key' }],
  ])('binds the credential: decryption fails for %s', (_label, change) => {
    const encrypted = cipher.encrypt(SECRET, binding);
    expect(() => cipher.decrypt(encrypted, { ...binding, ...change })).toThrow(
      CredentialDecryptionError,
    );
  });

  it('never includes the key or plaintext in error messages', () => {
    const encrypted = cipher.encrypt(SECRET, binding);
    try {
      createCredentialCipher(randomBytes(32), 'v1').decrypt(encrypted, binding);
      expect.unreachable();
    } catch (error) {
      const text = `${String(error)} ${JSON.stringify(error)}`;
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(key.toString('base64'));
      expect(text).not.toContain(key.toString('hex'));
    }
  });

  it('requires a 32-byte key', () => {
    expect(() => createCredentialCipher(randomBytes(16), 'v1')).toThrow(/32 bytes/);
  });
});
