// Build step: copy migrations and seed data into dist/assets, because the container image
// (pnpm deploy) ships dist/ only. src/db/paths.ts looks there first.
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const from = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const to = (p: string) => fileURLToPath(new URL(`../dist/assets/${p}`, import.meta.url));

rmSync(to(''), { recursive: true, force: true });
cpSync(from('infra/db/migrations'), to('migrations'), { recursive: true });
cpSync(from('infra/seed'), to('seed'), { recursive: true });
console.log('copied migrations and seed data to dist/assets');
