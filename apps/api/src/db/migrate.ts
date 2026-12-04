// Applies the SQL migrations in infra/db/migrations. Run as a separate step before the apps
// start (compose service `migrate`, `pnpm db:migrate`), never from several instances at once;
// an advisory lock makes an accidental concurrent run wait instead of racing.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { type DatabaseHandle } from './client.js';
import { migrationsDir } from './paths.js';

const MIGRATION_LOCK_ID = 727_001;

/** Needs a pool of at least 2: one connection holds the lock while the migrator runs. */
export async function runMigrations(handle: DatabaseHandle): Promise<void> {
  const client = await handle.pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await migrate(handle.db, { migrationsFolder: migrationsDir() });
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => undefined);
    client.release();
  }
}
