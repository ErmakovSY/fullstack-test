// Runs once per integration run: migrate the template database and drop worker databases left
// by earlier runs, so every worker clones a template with the current schema.
import pg from 'pg';
import { createDatabase } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { WORKER_DB_PREFIX, databaseName, requireEnv } from './env.js';

export default async function globalSetup(): Promise<void> {
  const templateUrl = requireEnv('TEST_TEMPLATE_DATABASE_URL');
  const admin = new pg.Client({ connectionString: requireEnv('TEST_DATABASE_URL') });
  await admin.connect();
  try {
    const stale = await admin.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname LIKE $1',
      [`${WORKER_DB_PREFIX}%`],
    );
    for (const { datname } of stale.rows) {
      await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    }
    // Nothing may stay connected to the template, or cloning it fails.
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [databaseName(templateUrl)],
    );
  } finally {
    await admin.end();
  }

  const template = createDatabase(templateUrl, { max: 2 });
  try {
    await runMigrations(template);
  } finally {
    await template.close();
  }
}
