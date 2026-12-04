// Vitest settings for this Node package. Same as vitest.shared.ts, except the resolve
// conditions: the shared list contains "import", which Vite also applies to require() calls
// inside CommonJS packages, so pg's require('pg-pool') got the ESM build and failed.
// Requested in docs/handoff.md; once vitest.shared.ts changes, these files can re-export it.
import { defineConfig } from 'vitest/config';

const conditions = ['@fena/source', 'module', 'node', 'development|production'];
const resolveConfig = {
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ['@fena/source'] } },
};

export const unitConfig = defineConfig({
  ...resolveConfig,
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts'],
    passWithNoTests: true,
  },
});

export const integrationConfig = defineConfig({
  ...resolveConfig,
  test: {
    environment: 'node',
    include: ['src/**/*.int.test.ts', 'test/**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    passWithNoTests: true,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Same template database as the api package (migrated once per run).
    globalSetup: ['../api/test/support/global-setup.ts'],
  },
});
