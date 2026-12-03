-- CreateEnum
CREATE TYPE "ApprovalExecutionOutcome" AS ENUM ('SUCCEEDED', 'TOOL_ERROR', 'NOT_EXECUTED', 'OUTCOME_UNKNOWN');

-- AlterEnum
ALTER TYPE "AuditEventType" ADD VALUE 'ADMIN_ACTION';

-- AlterTable
ALTER TABLE "ApprovalRequest" ADD COLUMN     "agentKeyHash" CHAR(64),
ADD COLUMN     "errorCode" VARCHAR(64),
ADD COLUMN     "executionId" UUID,
ADD COLUMN     "executionOutcome" "ApprovalExecutionOutcome",
ADD COLUMN     "serverConfigHash" CHAR(64),
ADD COLUMN     "toolSchemaHash" CHAR(64);

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "action" VARCHAR(64),
ADD COLUMN     "targetId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalRequest_executionId_key" ON "ApprovalRequest"("executionId");

-- CreateIndex
CREATE INDEX "AuditLog_toolName_createdAt_idx" ON "AuditLog"("toolName", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_policyDecision_createdAt_idx" ON "AuditLog"("policyDecision", "createdAt");


-- ─────────────────────────────────────────────────────────────────────────────
-- Hand-written invariants (not expressible in schema.prisma).
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_binding_hash_format_check"
  CHECK (
    ("agentKeyHash" IS NULL OR "agentKeyHash" ~ '^[0-9a-f]{64}$')
    AND ("serverConfigHash" IS NULL OR "serverConfigHash" ~ '^[0-9a-f]{64}$')
    AND ("toolSchemaHash" IS NULL OR "toolSchemaHash" ~ '^[0-9a-f]{64}$')
  );

-- An execution outcome exists only for a finished execution, and matches it:
-- EXECUTED means the tool ran; FAILED means it did not, or may not have.
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_execution_outcome_check"
  CHECK (
    "executionOutcome" IS NULL
    OR ("status" = 'EXECUTED' AND "executionOutcome" IN ('SUCCEEDED', 'TOOL_ERROR'))
    OR ("status" = 'FAILED' AND "executionOutcome" IN ('NOT_EXECUTED', 'OUTCOME_UNKNOWN'))
  );

ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_execution_id_check"
  CHECK ("executionId" IS NULL OR "claimedAt" IS NOT NULL);

-- The guard now also covers the new binding columns, the execution id and the
-- execution outcome, and refuses marking a request EXPIRED before its expiry.
CREATE OR REPLACE FUNCTION "gatemcp_approval_request_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."agentId" IS DISTINCT FROM OLD."agentId"
     OR NEW."serverId" IS DISTINCT FROM OLD."serverId"
     OR NEW."toolName" IS DISTINCT FROM OLD."toolName"
     OR NEW."arguments" IS DISTINCT FROM OLD."arguments"
     OR NEW."argumentsHash" IS DISTINCT FROM OLD."argumentsHash"
     OR NEW."agentKeyHash" IS DISTINCT FROM OLD."agentKeyHash"
     OR NEW."serverConfigHash" IS DISTINCT FROM OLD."serverConfigHash"
     OR NEW."toolSchemaHash" IS DISTINCT FROM OLD."toolSchemaHash"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'approval request binding fields are immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT (
      (OLD."status" = 'PENDING' AND NEW."status" IN ('APPROVED', 'REJECTED', 'EXPIRED'))
      OR (OLD."status" = 'APPROVED' AND NEW."status" IN ('EXECUTING', 'EXPIRED'))
      OR (OLD."status" = 'EXECUTING' AND NEW."status" IN ('EXECUTED', 'FAILED'))
    ) THEN
      RAISE EXCEPTION 'invalid approval status transition from % to %', OLD."status", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" IN ('APPROVED', 'EXECUTING') AND now() >= OLD."expiresAt" THEN
      RAISE EXCEPTION 'approval request has expired'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'EXPIRED' AND now() < OLD."expiresAt" THEN
      RAISE EXCEPTION 'approval request has not expired yet'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- decidedById may only be cleared (ON DELETE SET NULL of the admin).
  IF OLD."decidedAt" IS NOT NULL AND (
       NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt"
       OR NEW."decisionNote" IS DISTINCT FROM OLD."decisionNote"
       OR (NEW."decidedById" IS DISTINCT FROM OLD."decidedById" AND NEW."decidedById" IS NOT NULL)
     ) THEN
    RAISE EXCEPTION 'approval decision is immutable once recorded'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."claimedAt" IS NOT NULL AND (
       NEW."claimedAt" IS DISTINCT FROM OLD."claimedAt"
       OR NEW."executionId" IS DISTINCT FROM OLD."executionId"
     ) THEN
    RAISE EXCEPTION 'approval execution claim is immutable once recorded'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."completedAt" IS NOT NULL AND (
       NEW."completedAt" IS DISTINCT FROM OLD."completedAt"
       OR NEW."result" IS DISTINCT FROM OLD."result"
       OR NEW."errorCode" IS DISTINCT FROM OLD."errorCode"
       OR NEW."errorMessage" IS DISTINCT FROM OLD."errorMessage"
       OR NEW."executionOutcome" IS DISTINCT FROM OLD."executionOutcome"
     ) THEN
    RAISE EXCEPTION 'approval execution outcome is immutable once recorded'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
