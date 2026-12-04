import { mergeConfig } from 'vitest/config';
import { integrationConfig } from '../../vitest.shared.ts';

// Integration tests (*.int.test.ts) against real Postgres, Redis and simulators.
// Run through `pnpm test:integration` (scripts/test-integration.mjs), which sets the TEST_* env.
// The global setup migrates the template database; each worker clones its own database.
export default mergeConfig(integrationConfig, {
  test: { globalSetup: ['./test/support/global-setup.ts'] },
});
