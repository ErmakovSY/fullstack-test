// drizzle-kit config: `pnpm --filter @fena/api db:generate` writes SQL migrations to
// infra/db/migrations from src/db/schema.ts. Migrations are applied by src/migrate.ts.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: '../../infra/db/migrations',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://fena:fena@localhost:5432/fena_dev',
  },
  strict: true,
});
