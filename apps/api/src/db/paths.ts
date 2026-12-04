// Locations of the migrations and seed data. From sources they live in the repository
// (infra/db/migrations, infra/seed); the build copies them to dist/assets so the container
// image (which ships dist only) has them too. MIGRATIONS_DIR / SEED_DIR override both.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function firstExisting(label: string, candidates: string[]): string {
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`${label} not found; looked in ${candidates.join(', ')}`);
  return found;
}

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export function migrationsDir(): string {
  return firstExisting('migrations folder', [
    ...(process.env.MIGRATIONS_DIR ? [process.env.MIGRATIONS_DIR] : []),
    here('../assets/migrations'),
    here('../../../../infra/db/migrations'),
  ]);
}

export function seedDir(): string {
  return firstExisting('seed folder', [
    ...(process.env.SEED_DIR ? [process.env.SEED_DIR] : []),
    here('../assets/seed'),
    here('../../../../infra/seed'),
  ]);
}
