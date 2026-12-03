import { z } from 'zod';

const normalizedEmail = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
  z.email('Must be a valid email address').max(254),
);

/** New administrator passwords. Argon2 has no 72-byte truncation, so long passphrases work. */
export const newPasswordSchema = z
  .string()
  .min(12, 'Must be at least 12 characters')
  .max(256, 'Must be at most 256 characters');

export const bootstrapBodySchema = z.strictObject({
  email: normalizedEmail,
  password: newPasswordSchema,
});

/** Login accepts any non-empty password so the policy is not revealed by validation. */
export const loginBodySchema = z.strictObject({
  email: normalizedEmail,
  password: z.string().min(1).max(1024),
});
