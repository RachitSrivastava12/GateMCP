import { z } from 'zod';
import { ANY_TOOL, TOOL_NAME_PATTERN } from './authorize.js';

export const policyIdParamsSchema = z.object({ id: z.uuid('Must be a UUID') });

const policyAction = z.enum(['ALLOW', 'DENY', 'REQUIRE_APPROVAL']);

/** An exact upstream tool name (case-sensitive) or "*" for every tool on the server. */
const policyToolName = z
  .string()
  .refine(
    (value) => value === ANY_TOOL || TOOL_NAME_PATTERN.test(value),
    'Must be an exact tool name (1-128 of A-Z a-z 0-9 _ - .) or "*"',
  );

export const createPolicyBodySchema = z.strictObject({
  agentId: z.uuid('Must be a UUID'),
  serverId: z.uuid('Must be a UUID'),
  toolName: policyToolName,
  action: policyAction,
});

/**
 * Only the action can change. A policy's identity (agent, server, tool) is
 * fixed; to target something else, delete it and create a new one.
 */
export const updatePolicyBodySchema = z.strictObject({ action: policyAction });

export const listPoliciesQuerySchema = z.strictObject({
  agentId: z.uuid('Must be a UUID').optional(),
  serverId: z.uuid('Must be a UUID').optional(),
  toolName: policyToolName.optional(),
  action: policyAction.optional(),
});

/** Administrator dry run of the policy engine (no upstream contact, no arguments). */
export const evaluatePolicyBodySchema = z.strictObject({
  agentId: z.uuid('Must be a UUID'),
  serverId: z.uuid('Must be a UUID'),
  toolName: z.string().max(256),
});
