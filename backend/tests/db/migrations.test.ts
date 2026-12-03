import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { getTestDatabaseUrl, useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

function prisma(args: string[]): { status: number; output: string } {
  try {
    const output = execFileSync('node_modules/.bin/prisma', args, {
      env: { ...process.env, DATABASE_URL: getTestDatabaseUrl() },
      stdio: 'pipe',
    }).toString();
    return { status: 0, output };
  } catch (error) {
    const { status, stdout, stderr } = error as {
      status?: number;
      stdout?: Buffer;
      stderr?: Buffer;
    };
    return {
      status: status ?? 1,
      output: `${stdout?.toString() ?? ''}${stderr?.toString() ?? ''}`,
    };
  }
}

describe('migrations', () => {
  it('have all been applied to the test database', () => {
    const result = prisma(['migrate', 'status']);
    expect(result.output).toContain('Database schema is up to date');
    expect(result.status).toBe(0);
  });

  it('produce exactly the schema described by schema.prisma (no drift)', () => {
    const result = prisma([
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--exit-code',
    ]);
    // Exit code 0 means the diff is empty; 2 means the schema and database differ.
    expect(result.status, result.output).toBe(0);
  });

  it('install the hand-written CHECK constraints and triggers', async () => {
    const checks = await db.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace
      ORDER BY conname`;
    expect(checks.map((c) => c.conname)).toEqual([
      'Admin_email_normalized_check',
      'Agent_apiKeyHash_format_check',
      'Agent_apiKeyPrefix_not_blank_check',
      'Agent_name_not_blank_check',
      'ApprovalRequest_argumentsHash_format_check',
      'ApprovalRequest_arguments_object_check',
      'ApprovalRequest_binding_hash_format_check',
      'ApprovalRequest_execution_id_check',
      'ApprovalRequest_execution_outcome_check',
      'ApprovalRequest_expiry_after_creation_check',
      'ApprovalRequest_lifecycle_check',
      'ApprovalRequest_toolName_format_check',
      'AuditLog_argumentsHash_format_check',
      'AuditLog_latency_non_negative_check',
      'McpServer_auth_consistency_check',
      'McpServer_credential_complete_check',
      'McpServer_name_not_blank_check',
      'McpServer_namespace_format_check',
      'McpServer_url_scheme_check',
      'ToolPolicy_toolName_format_check',
    ]);

    const triggers = await db.$queryRaw<{ tgname: string }[]>`
      SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`;
    expect(triggers.map((t) => t.tgname)).toEqual([
      'ApprovalRequest_guard',
      'AuditLog_append_only',
    ]);
  });

  it('define the expected foreign-key delete behaviour', async () => {
    const fks = await db.$queryRaw<{ name: string; on_delete: string }[]>`
      SELECT conname AS name,
             CASE confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL'
                              WHEN 'r' THEN 'RESTRICT' WHEN 'a' THEN 'NO ACTION' END AS on_delete
      FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      ORDER BY conname`;
    expect(Object.fromEntries(fks.map((f) => [f.name, f.on_delete]))).toEqual({
      ApprovalRequest_agentId_fkey: 'CASCADE',
      ApprovalRequest_decidedById_fkey: 'SET NULL',
      ApprovalRequest_serverId_fkey: 'CASCADE',
      AuditLog_adminId_fkey: 'SET NULL',
      AuditLog_agentId_fkey: 'SET NULL',
      AuditLog_approvalRequestId_fkey: 'SET NULL',
      AuditLog_serverId_fkey: 'SET NULL',
      ToolPolicy_agentId_fkey: 'CASCADE',
      ToolPolicy_serverId_fkey: 'CASCADE',
    });
  });
});
