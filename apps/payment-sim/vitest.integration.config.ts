import { integrationConfig } from '../../vitest.shared.ts';

// Integration tests (*.int.test.ts) against real Postgres, Redis and simulators.
// Run through `pnpm test:integration` (scripts/test-integration.mjs), which sets the TEST_* env.
export default integrationConfig;
