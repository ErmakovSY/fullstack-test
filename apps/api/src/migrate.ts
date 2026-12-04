// `pnpm db:migrate` and the compose `migrate` service: apply migrations to DATABASE_URL, exit.
import { createDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('migrate: DATABASE_URL is not set');
  process.exit(1);
}

const handle = createDatabase(url, { max: 2 });
try {
  await runMigrations(handle);
  console.log('migrate: database is up to date');
} catch (error) {
  console.error('migrate: failed', error);
  process.exitCode = 1;
} finally {
  await handle.close();
}
