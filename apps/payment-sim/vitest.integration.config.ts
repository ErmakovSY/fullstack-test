import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.ts';

// Integration tests: *.int.test.ts, run against real Postgres, Redis and simulators.
// Started by `pnpm test:integration` (scripts/test-integration.mjs), which provides the TEST_* env.
export default mergeConfig(shared, {
  test: {
    include: ['src/**/*.int.test.ts', 'test/**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
