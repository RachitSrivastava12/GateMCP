import { z } from 'zod';

export const agentIdParamsSchema = z.object({ id: z.uuid('Must be a UUID') });

const agentName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/,
    'May contain letters, digits, spaces, dots, hyphens and underscores',
  );

const agentDescription = z.string().trim().max(500).nullable();

export const createAgentBodySchema = z.strictObject({
  name: agentName,
  description: agentDescription.optional(),
});

export const updateAgentBodySchema = z
  .strictObject({
    name: agentName.optional(),
    description: agentDescription.optional(),
  })
  .refine((body) => body.name !== undefined || body.description !== undefined, {
    error: 'Provide at least one of name or description',
  });

export const listAgentsQuerySchema = z.strictObject({
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});
