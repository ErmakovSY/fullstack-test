// Shared Vitest settings for every workspace package.
// Workspace packages resolve to their TypeScript sources through the "@fena/source" export
// condition, so tests never need a prior build of the dependencies.
//
// Package configs:
//   vitest.config.ts              export default unitConfig;          (pnpm test)
//   vitest.integration.config.ts  export default integrationConfig;   (pnpm test:integration)
// Extend with mergeConfig(integrationConfig, { test: { globalSetup: [...] } }), but do not
// re-set include/exclude through mergeConfig: it concatenates arrays.
//
// Resolve conditions = Vite's defaults plus "@fena/source". Do not add "import"/"require"/
// "default": Vite applies the list to require() inside CommonJS packages too, so "import" made
// pg's require('pg-pool') load the ESM build ("Class extends value [object Module]").
import { defineConfig } from 'vitest/config';

/** Condition that maps workspace packages to their TypeScript sources. */
export const sourceCondition = '@fena/source';

/** Node packages (api, worker, simulators, domain, shared): Vite's defaultServerConditions. */
export const nodeConditions = [sourceCondition, 'module', 'node', 'development|production'];

/**
 * Browser code (apps/web): Vite's defaultClientConditions. apps/web gets the same list from
 * its vite.config.ts (`[sourceCondition, ...defaultClientConditions]`).
 */
export const browserConditions = [sourceCondition, 'module', 'browser', 'development|production'];

const resolveConfig = {
  resolve: { conditions: nodeConditions },
  ssr: {
    resolve: { conditions: nodeConditions, externalConditions: [sourceCondition] },
  },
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
