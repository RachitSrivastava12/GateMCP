import { z } from 'zod';

export const approvalIdParamsSchema = z.object({ id: z.uuid('Must be a UUID') });

const approvalStatus = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'EXECUTING',
  'EXECUTED',
  'FAILED',
]);

export const listApprovalsQuerySchema = z.strictObject({
  status: approvalStatus.optional(),
  agentId: z.uuid('Must be a UUID').optional(),
  serverId: z.uuid('Must be a UUID').optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});

export const decideApprovalBodySchema = z.strictObject({
  note: z.string().trim().max(1000).optional(),
  /** The hash the administrator reviewed; the decision applies only if it still matches. */
  argumentsHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'Must be a SHA-256 hex digest')
    .optional(),
});

export const agentListApprovalsQuerySchema = z.strictObject({
  status: approvalStatus.optional(),
});
