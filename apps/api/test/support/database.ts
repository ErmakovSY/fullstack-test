// Per-worker test database: cloned from the migrated template on first use, then reset to the
// provided data + fixtures before each test.
import pg from 'pg';
import { type DatabaseHandle, createDatabase } from '../../src/db/client.js';
import { type SeedData, loadSeedData, resetDatabase } from '../../src/db/seed.js';
import { WORKER_DB_PREFIX, databaseName, requireEnv, withDatabase, workerId } from './env.js';

let seedData: SeedData | undefined;

export function workerDatabaseUrl(): string {
  return withDatabase(requireEnv('TEST_DATABASE_URL'), `${WORKER_DB_PREFIX}${workerId()}`);
}

/** Creates this worker's database from the template if it does not exist yet. */
export async function ensureWorkerDatabase(): Promise<string> {
  const url = workerDatabaseUrl();
  const name = databaseName(url);
  const admin = new pg.Client({ connectionString: requireEnv('TEST_DATABASE_URL') });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount === 0) {
      const template = databaseName(requireEnv('TEST_TEMPLATE_DATABASE_URL'));
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
    }
  } finally {
    await admin.end();
  }
  return url;
}

export async function openTestDatabase(): Promise<DatabaseHandle> {
  return createDatabase(await ensureWorkerDatabase(), { max: 20 });
}

/** Empties every table and loads provided data + fixtures. */
export async function resetTestData(handle: DatabaseHandle): Promise<void> {
  seedData ??= loadSeedData({ fixtures: true });
  await resetDatabase(handle.db, structuredClone(seedData));
}
