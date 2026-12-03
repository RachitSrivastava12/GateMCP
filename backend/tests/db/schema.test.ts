import { describe, expect, it } from 'vitest';
import { createAdmin, createAgent, createServer, encryptedCredentialFields } from './factories.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

describe('Admin', () => {
  it('generates UUID primary keys and timestamps in the database', async () => {
    const admin = await createAdmin(db, { email: 'owner@example.test' });
    expect(admin.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(admin.createdAt).toBeInstanceOf(Date);
  });

  it('enforces unique emails', async () => {
    await createAdmin(db, { email: 'dup@example.test' });
    await expect(createAdmin(db, { email: 'dup@example.test' })).rejects.toThrow(/Unique/i);
  });

  it.each(['Owner@Example.test', ' owner@example.test', 'no-at-sign'])(
    'rejects unnormalized or malformed email %j',
    async (email) => {
      await expect(createAdmin(db, { email })).rejects.toThrow(/Admin_email_normalized_check/);
    },
  );
});

describe('Agent', () => {
  it('defaults to ACTIVE', async () => {
    const agent = await createAgent(db);
    expect(agent.status).toBe('ACTIVE');
  });

  it('enforces unique names and key hashes', async () => {
    const agent = await createAgent(db, { name: 'alpha' });
    await expect(createAgent(db, { name: 'alpha' })).rejects.toThrow(/Unique/i);
    await expect(createAgent(db, { apiKeyHash: agent.apiKeyHash })).rejects.toThrow(/Unique/i);
  });

  it.each([
    ['plaintext key', 'gmcp_plaintextkeyvalue'],
    ['uppercase hex', 'A'.repeat(64)],
    ['short hex', 'a'.repeat(63)],
  ])('rejects a non-digest apiKeyHash (%s)', async (_label, apiKeyHash) => {
    await expect(createAgent(db, { apiKeyHash })).rejects.toThrow();
  });

  it('rejects blank names', async () => {
    await expect(createAgent(db, { name: '   ' })).rejects.toThrow(/Agent_name_not_blank_check/);
  });
});

describe('McpServer', () => {
  it('stores servers without credentials by default', async () => {
    const server = await createServer(db);
    expect(server).toMatchObject({
      status: 'ACTIVE',
      authType: 'NONE',
      credentialCiphertext: null,
      credentialIv: null,
      credentialAuthTag: null,
      credentialKeyId: null,
    });
  });

  it('round-trips encrypted credential bytes', async () => {
    const fields = encryptedCredentialFields();
    const server = await createServer(db, { authType: 'BEARER', ...fields });
    const loaded = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(Buffer.from(loaded.credentialCiphertext ?? [])).toEqual(
      Buffer.from(fields.credentialCiphertext),
    );
    expect(loaded.credentialIv?.length).toBe(12);
    expect(loaded.credentialAuthTag?.length).toBe(16);
  });

  it('enforces unique names and namespaces', async () => {
    await createServer(db, { name: 'crm', namespace: 'crm' });
    await expect(createServer(db, { name: 'crm' })).rejects.toThrow(/Unique/i);
    await expect(createServer(db, { namespace: 'crm' })).rejects.toThrow(/Unique/i);
  });

  it.each(['CRM', '1crm', 'crm-tools', 'crm__x', 'crm tools', ''])(
    'rejects invalid namespace %j',
    async (namespace) => {
      await expect(createServer(db, { namespace })).rejects.toThrow(
        /McpServer_namespace_format_check/,
      );
    },
  );

  it.each(['ftp://example.test', 'file:///etc/passwd', 'example.test/mcp'])(
    'rejects non-http(s) URL %j',
    async (url) => {
      await expect(createServer(db, { url })).rejects.toThrow(/McpServer_url_scheme_check/);
    },
  );

  it('rejects partially stored credentials', async () => {
    const partial = { ...encryptedCredentialFields(), credentialAuthTag: null };
    await expect(createServer(db, { authType: 'BEARER', ...partial })).rejects.toThrow(
      /McpServer_credential_complete_check/,
    );
  });

  it('rejects IVs and tags of the wrong size', async () => {
    await expect(
      createServer(db, {
        authType: 'BEARER',
        ...encryptedCredentialFields(),
        credentialIv: new Uint8Array(16),
      }),
    ).rejects.toThrow(/McpServer_credential_complete_check/);
  });

  it('requires auth type and credentials to agree', async () => {
    await expect(createServer(db, { authType: 'BEARER' })).rejects.toThrow(
      /McpServer_auth_consistency_check/,
    );
    await expect(
      createServer(db, { authType: 'NONE', ...encryptedCredentialFields() }),
    ).rejects.toThrow(/McpServer_auth_consistency_check/);
    await expect(
      createServer(db, { authType: 'CUSTOM_HEADER', ...encryptedCredentialFields() }),
    ).rejects.toThrow(/McpServer_auth_consistency_check/);
    await expect(
      createServer(db, {
        authType: 'CUSTOM_HEADER',
        authHeaderName: 'X-Api-Key: injected',
        ...encryptedCredentialFields(),
      }),
    ).rejects.toThrow(/McpServer_auth_consistency_check/);

    const ok = await createServer(db, {
      authType: 'CUSTOM_HEADER',
      authHeaderName: 'X-Api-Key',
      ...encryptedCredentialFields(),
    });
    expect(ok.authHeaderName).toBe('X-Api-Key');
  });
});

describe('ToolPolicy', () => {
  it('allows one policy per agent, server and tool', async () => {
    const [agent, server] = await Promise.all([createAgent(db), createServer(db)]);
    const base = { agentId: agent.id, serverId: server.id, toolName: 'list_customers' };
    await db.toolPolicy.create({ data: { ...base, action: 'ALLOW' } });
    await expect(db.toolPolicy.create({ data: { ...base, action: 'DENY' } })).rejects.toThrow(
      /Unique/i,
    );
    // A wildcard policy is a distinct row; precedence is decided by the policy engine.
    await db.toolPolicy.create({ data: { ...base, toolName: '*', action: 'DENY' } });
  });

  it('rejects references to missing agents or servers', async () => {
    const server = await createServer(db);
    await expect(
      db.toolPolicy.create({
        data: {
          agentId: '00000000-0000-4000-8000-000000000000',
          serverId: server.id,
          toolName: 'x',
          action: 'ALLOW',
        },
      }),
    ).rejects.toThrow(/Foreign key/i);
  });

  it.each(['', 'list customers', 'tab\tname'])('rejects tool name %j', async (toolName) => {
    const [agent, server] = await Promise.all([createAgent(db), createServer(db)]);
    await expect(
      db.toolPolicy.create({
        data: { agentId: agent.id, serverId: server.id, toolName, action: 'ALLOW' },
      }),
    ).rejects.toThrow(/ToolPolicy_toolName_format_check/);
  });

  it('is removed when its agent or server is deleted', async () => {
    const [agent, server] = await Promise.all([createAgent(db), createServer(db)]);
    await db.toolPolicy.create({
      data: { agentId: agent.id, serverId: server.id, toolName: 'a', action: 'ALLOW' },
    });
    await db.agent.delete({ where: { id: agent.id } });
    expect(await db.toolPolicy.count()).toBe(0);
  });
});

describe('timestamps', () => {
  it('stores application timestamps consistently with the database clock', async () => {
    // Regression test: without the UTC session time zone, values written from
    // JavaScript were shifted by the server's UTC offset.
    // Compared against PostgreSQL's own now(), because Prisma fills
    // @default(now()) client-side, so createdAt would be shifted the same way.
    const admin = await createAdmin(db);
    await db.admin.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    const [row] = await db.$queryRaw<{ written: number; created: number }[]>`
      SELECT abs(extract(epoch FROM ("lastLoginAt" - now())))::float8 AS written,
             abs(extract(epoch FROM ("createdAt" - now())))::float8 AS created
      FROM "Admin" WHERE id = ${admin.id}::uuid`;
    expect(row?.written).toBeLessThan(5);
    expect(row?.created).toBeLessThan(5);

    const loaded = await db.admin.findUniqueOrThrow({ where: { id: admin.id } });
    expect(Math.abs((loaded.lastLoginAt?.getTime() ?? 0) - Date.now())).toBeLessThan(5_000);
  });
});
