// Shared Vitest settings for every workspace package.
// Workspace packages resolve to their TypeScript sources through the "@fena/source" export
// condition, so tests never need a prior build of the dependencies.
//
// Package configs:
//   vitest.config.ts              export default unitConfig;          (pnpm test)
//   vitest.integration.config.ts  export default integrationConfig;   (pnpm test:integration)
// Extend with mergeConfig(unitConfig, {...}) but do not re-set include/exclude through
// mergeConfig: it concatenates arrays.
import { defineConfig } from 'vitest/config';

const conditions = ['@fena/source', 'module', 'node', 'import', 'default'];

const resolveConfig = {
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ['@fena/source'] } },
};

/** Unit tests: *.test.ts, no infrastructure. */
export const unitConfig = defineConfig({
  ...resolveConfig,
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts'],
    passWithNoTests: true,
  },
});

/** Integration tests: *.int.test.ts, against real Postgres, Redis and simulators. */
export const integrationConfig = defineConfig({
  ...resolveConfig,
  test: {
    environment: 'node',
    include: ['src/**/*.int.test.ts', 'test/**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    passWithNoTests: true,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

export default unitConfig;
