import { createHash, timingSafeEqual } from 'node:crypto';

/** Compares two secrets in constant time, regardless of their lengths. */
export function secretsEqual(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}
