-- CreateEnum
CREATE TYPE "AgentStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "McpServerStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "UpstreamAuthType" AS ENUM ('NONE', 'BEARER', 'CUSTOM_HEADER');

-- CreateEnum
CREATE TYPE "PolicyAction" AS ENUM ('ALLOW', 'DENY', 'REQUIRE_APPROVAL');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTING', 'EXECUTED', 'FAILED');

-- CreateEnum
CREATE TYPE "AuditEventType" AS ENUM ('TOOL_CALL', 'APPROVAL_REQUESTED', 'APPROVAL_APPROVED', 'APPROVAL_REJECTED', 'APPROVAL_EXPIRED', 'APPROVED_CALL_EXECUTED');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('NOT_EXECUTED', 'SUCCEEDED', 'FAILED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "AuditSource" AS ENUM ('GATEWAY', 'PLAYGROUND', 'DASHBOARD');

-- CreateTable
CREATE TABLE "Admin" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(254) NOT NULL,
    "passwordHash" VARCHAR(255) NOT NULL,
    "lastLoginAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Admin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "status" "AgentStatus" NOT NULL DEFAULT 'ACTIVE',
    "apiKeyHash" CHAR(64) NOT NULL,
    "apiKeyPrefix" VARCHAR(32) NOT NULL,
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpServer" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "namespace" VARCHAR(32) NOT NULL,
    "description" VARCHAR(500),
    "url" VARCHAR(2048) NOT NULL,
    "status" "McpServerStatus" NOT NULL DEFAULT 'ACTIVE',
    "authType" "UpstreamAuthType" NOT NULL DEFAULT 'NONE',
    "authHeaderName" VARCHAR(100),
    "credentialCiphertext" BYTEA,
    "credentialIv" BYTEA,
    "credentialAuthTag" BYTEA,
    "credentialKeyId" VARCHAR(32),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "McpServer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolPolicy" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "agentId" UUID NOT NULL,
    "serverId" UUID NOT NULL,
    "toolName" VARCHAR(255) NOT NULL,
    "action" "PolicyAction" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ToolPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalRequest" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "agentId" UUID NOT NULL,
    "serverId" UUID NOT NULL,
    "toolName" VARCHAR(255) NOT NULL,
    "arguments" JSONB NOT NULL,
    "argumentsHash" CHAR(64) NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "decisionNote" VARCHAR(1000),
    "claimedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "result" JSONB,
    "errorMessage" VARCHAR(1000),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "eventType" "AuditEventType" NOT NULL,
    "source" "AuditSource" NOT NULL,
    "agentId" UUID,
    "agentName" VARCHAR(100),
    "serverId" UUID,
    "serverName" VARCHAR(100),
    "toolName" VARCHAR(255),
    "approvalRequestId" UUID,
    "adminId" UUID,
    "policyDecision" "PolicyAction",
    "decisionReason" VARCHAR(64),
    "executionStatus" "ExecutionStatus" NOT NULL DEFAULT 'NOT_EXECUTED',
    "latencyMs" INTEGER,
    "argumentsHash" CHAR(64),
    "errorCode" VARCHAR(64),
    "errorMessage" VARCHAR(1000),

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Admin_email_key" ON "Admin"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_name_key" ON "Agent"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_apiKeyHash_key" ON "Agent"("apiKeyHash");

-- CreateIndex
CREATE INDEX "Agent_status_idx" ON "Agent"("status");

-- CreateIndex
CREATE UNIQUE INDEX "McpServer_name_key" ON "McpServer"("name");

-- CreateIndex
CREATE UNIQUE INDEX "McpServer_namespace_key" ON "McpServer"("namespace");

-- CreateIndex
CREATE INDEX "McpServer_status_idx" ON "McpServer"("status");

-- CreateIndex
CREATE INDEX "ToolPolicy_serverId_idx" ON "ToolPolicy"("serverId");

-- CreateIndex
CREATE UNIQUE INDEX "ToolPolicy_agentId_serverId_toolName_key" ON "ToolPolicy"("agentId", "serverId", "toolName");

-- CreateIndex
CREATE INDEX "ApprovalRequest_status_expiresAt_idx" ON "ApprovalRequest"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "ApprovalRequest_agentId_status_idx" ON "ApprovalRequest"("agentId", "status");

-- CreateIndex
CREATE INDEX "ApprovalRequest_serverId_idx" ON "ApprovalRequest"("serverId");

-- CreateIndex
CREATE INDEX "ApprovalRequest_createdAt_idx" ON "ApprovalRequest"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_id_idx" ON "AuditLog"("createdAt" DESC, "id");

-- CreateIndex
CREATE INDEX "AuditLog_agentId_createdAt_idx" ON "AuditLog"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_serverId_createdAt_idx" ON "AuditLog"("serverId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_eventType_createdAt_idx" ON "AuditLog"("eventType", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_executionStatus_createdAt_idx" ON "AuditLog"("executionStatus", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_approvalRequestId_idx" ON "AuditLog"("approvalRequestId");

-- AddForeignKey
ALTER TABLE "ToolPolicy" ADD CONSTRAINT "ToolPolicy_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolPolicy" ADD CONSTRAINT "ToolPolicy_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "McpServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "McpServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "Admin"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "McpServer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "Admin"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────────────────────
-- Hand-written invariants (not expressible in schema.prisma).
-- ─────────────────────────────────────────────────────────────────────────────

-- Admin: emails are stored normalized (lower-case, trimmed).
ALTER TABLE "Admin" ADD CONSTRAINT "Admin_email_normalized_check"
  CHECK ("email" = lower(btrim("email")) AND position('@' in "email") > 1);

-- Agent: only a SHA-256 hex digest may be stored as the key hash.
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_name_not_blank_check"
  CHECK (char_length(btrim("name")) > 0);
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_apiKeyHash_format_check"
  CHECK ("apiKeyHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_apiKeyPrefix_not_blank_check"
  CHECK (char_length("apiKeyPrefix") > 0);

-- McpServer: namespaces are lower-case identifiers without "__", which is
-- reserved as the gateway's namespace separator.
ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_name_not_blank_check"
  CHECK (char_length(btrim("name")) > 0);
ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_namespace_format_check"
  CHECK ("namespace" ~ '^[a-z][a-z0-9_]*$' AND position('__' in "namespace") = 0);
ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_url_scheme_check"
  CHECK ("url" ~* '^https?://');
-- The encrypted credential columns are all set or all NULL, with AES-GCM
-- sizes (96-bit IV, 128-bit tag).
ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_credential_complete_check"
  CHECK (
    num_nulls("credentialCiphertext", "credentialIv", "credentialAuthTag", "credentialKeyId") IN (0, 4)
    AND ("credentialIv" IS NULL OR octet_length("credentialIv") = 12)
    AND ("credentialAuthTag" IS NULL OR octet_length("credentialAuthTag") = 16)
    AND ("credentialCiphertext" IS NULL OR octet_length("credentialCiphertext") > 0)
  );
-- The auth type determines which credential fields must be present.
ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_auth_consistency_check"
  CHECK (
    ("authType" = 'NONE'
      AND "credentialCiphertext" IS NULL AND "authHeaderName" IS NULL)
    OR ("authType" = 'BEARER'
      AND "credentialCiphertext" IS NOT NULL AND "authHeaderName" IS NULL)
    OR ("authType" = 'CUSTOM_HEADER'
      AND "credentialCiphertext" IS NOT NULL
      AND "authHeaderName" IS NOT NULL
      AND "authHeaderName" ~ '^[A-Za-z0-9-]+$')
  );

-- ToolPolicy: a tool name or the "*" wildcard, without whitespace.
ALTER TABLE "ToolPolicy" ADD CONSTRAINT "ToolPolicy_toolName_format_check"
  CHECK (char_length("toolName") > 0 AND "toolName" !~ '\s');

-- ApprovalRequest: shape and lifecycle consistency.
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_toolName_format_check"
  CHECK (char_length("toolName") > 0 AND "toolName" <> '*' AND "toolName" !~ '\s');
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_arguments_object_check"
  CHECK (jsonb_typeof("arguments") = 'object');
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_argumentsHash_format_check"
  CHECK ("argumentsHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_expiry_after_creation_check"
  CHECK ("expiresAt" > "createdAt");
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_lifecycle_check"
  CHECK (
    ("status" <> 'PENDING' OR ("decidedAt" IS NULL AND "claimedAt" IS NULL AND "completedAt" IS NULL))
    AND ("status" NOT IN ('APPROVED', 'REJECTED', 'EXECUTING', 'EXECUTED', 'FAILED') OR "decidedAt" IS NOT NULL)
    AND ("status" NOT IN ('EXECUTING', 'EXECUTED', 'FAILED') OR "claimedAt" IS NOT NULL)
    AND ("status" NOT IN ('EXECUTED', 'FAILED') OR "completedAt" IS NOT NULL)
  );

-- AuditLog: value sanity.
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_latency_non_negative_check"
  CHECK ("latencyMs" IS NULL OR "latencyMs" >= 0);
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_argumentsHash_format_check"
  CHECK ("argumentsHash" IS NULL OR "argumentsHash" ~ '^[0-9a-f]{64}$');

-- ApprovalRequest guard:
--  * the binding (agent, server, tool, arguments, hash, expiry) is immutable;
--  * only the documented status transitions are allowed, so a request that has
--    been claimed, executed, rejected or expired can never be re-approved or
--    re-claimed (replay protection);
--  * approval and claiming are refused at or after expiresAt, judged by the
--    database clock;
--  * decision, claim and outcome fields cannot be rewritten once set.
CREATE FUNCTION "gatemcp_approval_request_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."agentId" IS DISTINCT FROM OLD."agentId"
     OR NEW."serverId" IS DISTINCT FROM OLD."serverId"
     OR NEW."toolName" IS DISTINCT FROM OLD."toolName"
     OR NEW."arguments" IS DISTINCT FROM OLD."arguments"
     OR NEW."argumentsHash" IS DISTINCT FROM OLD."argumentsHash"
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

  IF OLD."claimedAt" IS NOT NULL AND NEW."claimedAt" IS DISTINCT FROM OLD."claimedAt" THEN
    RAISE EXCEPTION 'approval execution claim is immutable once recorded'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."completedAt" IS NOT NULL AND (
       NEW."completedAt" IS DISTINCT FROM OLD."completedAt"
       OR NEW."result" IS DISTINCT FROM OLD."result"
       OR NEW."errorMessage" IS DISTINCT FROM OLD."errorMessage"
     ) THEN
    RAISE EXCEPTION 'approval execution outcome is immutable once recorded'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "ApprovalRequest_guard"
  BEFORE UPDATE ON "ApprovalRequest"
  FOR EACH ROW EXECUTE FUNCTION "gatemcp_approval_request_guard"();

-- AuditLog guard: entries are append-only. The only permitted update is a
-- reference column being cleared by ON DELETE SET NULL; the name snapshots
-- keep the history readable afterwards.
CREATE FUNCTION "gatemcp_audit_log_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  reference_columns CONSTANT text[] := ARRAY['agentId', 'serverId', 'approvalRequestId', 'adminId'];
BEGIN
  IF (to_jsonb(NEW) - reference_columns) IS DISTINCT FROM (to_jsonb(OLD) - reference_columns)
     OR (NEW."agentId" IS DISTINCT FROM OLD."agentId" AND NEW."agentId" IS NOT NULL)
     OR (NEW."serverId" IS DISTINCT FROM OLD."serverId" AND NEW."serverId" IS NOT NULL)
     OR (NEW."approvalRequestId" IS DISTINCT FROM OLD."approvalRequestId" AND NEW."approvalRequestId" IS NOT NULL)
     OR (NEW."adminId" IS DISTINCT FROM OLD."adminId" AND NEW."adminId" IS NOT NULL) THEN
    RAISE EXCEPTION 'audit log entries are append-only'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "AuditLog_append_only"
  BEFORE UPDATE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION "gatemcp_audit_log_guard"();
