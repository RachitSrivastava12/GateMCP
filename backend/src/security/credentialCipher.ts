import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Bumped if the associated-data layout ever changes. */
const AAD_VERSION = 'gatemcp/mcp-server-credential/v1';

/** The four database columns that hold one encrypted credential. */
export interface EncryptedCredential {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  keyId: string;
}

/**
 * What a credential is bound to. Changing any of these makes decryption fail,
 * so a ciphertext copied to another server row, or left behind after the
 * server's origin or authentication scheme changed, can never be used.
 */
export interface CredentialBinding {
  serverId: string;
  /** Origin (scheme, host, port) of the upstream URL. */
  origin: string;
  authType: string;
  authHeaderName: string | null;
}

export class CredentialDecryptionError extends Error {
  override readonly name = 'CredentialDecryptionError';
}

export interface CredentialCipher {
  encrypt(plaintext: string, binding: CredentialBinding): EncryptedCredential;
  decrypt(encrypted: EncryptedCredential, binding: CredentialBinding): string;
}

function associatedData(binding: CredentialBinding, keyId: string): Buffer {
  // JSON array encoding is unambiguous: no field can bleed into another.
  return Buffer.from(
    JSON.stringify([
      AAD_VERSION,
      keyId,
      binding.serverId,
      binding.origin,
      binding.authType,
      binding.authHeaderName,
    ]),
    'utf8',
  );
}

/**
 * AES-256-GCM encryption for upstream credentials. Every encryption uses a
 * fresh random 96-bit IV. The key lives only in process memory (from the
 * environment); the key ID is stored with each ciphertext so a credential
 * encrypted under a different key is detected rather than mis-decrypted.
 */
export function createCredentialCipher(key: Buffer, keyId: string): CredentialCipher {
  if (key.length !== 32) throw new Error('Credential encryption key must be 32 bytes');
  const secretKey = Buffer.from(key);

  return {
    encrypt(plaintext, binding) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, secretKey, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(associatedData(binding, keyId));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return { ciphertext, iv, authTag: cipher.getAuthTag(), keyId };
    },

    decrypt(encrypted, binding) {
      if (encrypted.keyId !== keyId) {
        throw new CredentialDecryptionError(
          'Credential was encrypted with a different key; re-enter the credential',
        );
      }
      if (encrypted.iv.length !== IV_BYTES || encrypted.authTag.length !== TAG_BYTES) {
        throw new CredentialDecryptionError('Stored credential is malformed');
      }
      try {
        const decipher = createDecipheriv(ALGORITHM, secretKey, encrypted.iv, {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(associatedData(binding, keyId));
        decipher.setAuthTag(encrypted.authTag);
        return Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]).toString(
          'utf8',
        );
      } catch {
        // Deliberately generic: wrong key, tampering and binding mismatch look alike.
        throw new CredentialDecryptionError('Stored credential could not be decrypted');
      }
    },
  };
}
