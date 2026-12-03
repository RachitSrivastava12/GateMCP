import { randomBytes } from 'node:crypto';
import { sha256Hex } from '../lib/canonicalJson.js';

export const API_KEY_PREFIX = 'gmcp_';
/** Characters of the key, including the prefix, kept for display. */
const DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 8;

export interface GeneratedApiKey {
  /** The plaintext key. Show it once; never persist or log it. */
  key: string;
  /** SHA-256 hex digest, the only form stored in the database. */
  hash: string;
  /** Non-secret leading characters for identifying the key in the UI. */
  displayPrefix: string;
}

/**
 * Generates an agent API key with 256 bits of entropy. Because the key is
 * uniformly random and long, a fast unsalted SHA-256 digest is sufficient for
 * storage: brute-forcing the preimage is infeasible, and the digest supports
 * constant-time indexed lookup.
 */
export function generateApiKey(): GeneratedApiKey {
  const key = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { key, hash: hashApiKey(key), displayPrefix: key.slice(0, DISPLAY_PREFIX_LENGTH) };
}

/** Matches the exact shape of keys produced by generateApiKey. */
export const API_KEY_PATTERN = /^gmcp_[A-Za-z0-9_-]{43}$/;

export function isWellFormedApiKey(value: string): boolean {
  return API_KEY_PATTERN.test(value);
}

export function hashApiKey(key: string): string {
  return sha256Hex(key);
}
