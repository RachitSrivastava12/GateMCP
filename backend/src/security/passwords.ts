import { argon2, randomBytes, timingSafeEqual, type Argon2Parameters } from 'node:crypto';

/**
 * Argon2id password hashing using Node's built-in implementation (Node >= 24.7).
 *
 * Parameters follow the second recommended option of RFC 9106 §4:
 * 64 MiB memory, 3 passes, 4 lanes, 16-byte salt, 32-byte tag.
 * Hashes are stored in the standard PHC string format so parameters can be
 * raised later while existing hashes stay verifiable.
 */
export const ARGON2_PARAMS = { memoryKiB: 65_536, passes: 3, parallelism: 4 } as const;
const SALT_BYTES = 16;
const TAG_BYTES = 32;

// Bounds for hashes read back from storage, so a corrupted or tampered value
// cannot make verification consume unbounded memory or time.
const MAX_MEMORY_KIB = 262_144;
const MAX_PASSES = 10;
const MAX_PARALLELISM = 16;

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{16,64})\$([A-Za-z0-9+/]{16,128})$/;

function deriveKey(
  password: string,
  salt: Buffer,
  params: { memoryKiB: number; passes: number; parallelism: number },
  tagLength: number,
): Promise<Buffer> {
  const parameters: Argon2Parameters = {
    message: password,
    nonce: salt,
    memory: params.memoryKiB,
    passes: params.passes,
    parallelism: params.parallelism,
    tagLength,
  };
  return new Promise((resolve, reject) => {
    argon2('argon2id', parameters, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

const b64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const tag = await deriveKey(password, salt, ARGON2_PARAMS, TAG_BYTES);
  const { memoryKiB, passes, parallelism } = ARGON2_PARAMS;
  return `$argon2id$v=19$m=${memoryKiB},t=${passes},p=${parallelism}$${b64(salt)}$${b64(tag)}`;
}

/** Constant-time verification. Returns false (never throws) for malformed hashes. */
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const match = PHC_PATTERN.exec(encoded);
  if (!match) return false;
  const [, m, t, p, saltB64, tagB64] = match;
  const params = { memoryKiB: Number(m), passes: Number(t), parallelism: Number(p) };
  if (
    params.memoryKiB < 8 * params.parallelism ||
    params.memoryKiB > MAX_MEMORY_KIB ||
    params.passes < 1 ||
    params.passes > MAX_PASSES ||
    params.parallelism < 1 ||
    params.parallelism > MAX_PARALLELISM
  ) {
    return false;
  }
  const salt = Buffer.from(saltB64 ?? '', 'base64');
  const expected = Buffer.from(tagB64 ?? '', 'base64');
  const actual = await deriveKey(password, salt, params, expected.length);
  return timingSafeEqual(actual, expected);
}

let dummyHash: Promise<string> | undefined;

/**
 * A valid hash of a random password, used to spend the same time on logins for
 * unknown accounts as for known ones, so response timing does not reveal
 * which email addresses are registered.
 */
export function getDummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
  return dummyHash;
}
