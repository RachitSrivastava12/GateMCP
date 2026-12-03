import { createDatabase } from '../src/db/client.js';
import { assertSeedAllowed, seedDevelopmentData } from '../src/db/seed.js';

async function main(): Promise<void> {
  assertSeedAllowed(process.env.NODE_ENV);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');

  const db = createDatabase(databaseUrl, { maxConnections: 1 });
  try {
    const updateDemoPolicies = process.env.SEED_UPDATE_DEMO_POLICIES === 'true';
    const result = await seedDevelopmentData(db, { updateDemoPolicies });
    process.stdout.write('Seeded demo server, demo agent and tool policies.\n');
    if (result.differingPolicies.length > 0) {
      process.stdout.write(
        updateDemoPolicies
          ? '\nUpdated existing demo-agent policies to the demo configuration:\n'
          : '\nThese existing demo-agent policies differ from the demo configuration and were NOT changed:\n',
      );
      for (const p of result.differingPolicies) {
        process.stdout.write(`  ${p.toolName}: ${p.current} -> ${p.demo}\n`);
      }
      if (!updateDemoPolicies) {
        process.stdout.write(
          'To apply them, change them on the Policies page, or run:\n  SEED_UPDATE_DEMO_POLICIES=true npm run db:seed\n',
        );
      }
    }
    if (result.newAgentApiKey) {
      // Shown exactly once, on creation. Only its hash is stored.
      process.stdout.write(
        `\nDemo agent API key (shown only once, store it now):\n  ${result.newAgentApiKey}\n\n`,
      );
    } else {
      process.stdout.write('Demo agent already exists; its API key was not changed.\n');
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Seed failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
  );
  process.exit(1);
});
