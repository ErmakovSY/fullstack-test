import { mergeConfig } from 'vitest/config';
import { integrationConfig } from '../../vitest.shared.ts';

// Worker integration tests run the API and the worker together; they share the api package's
// template database setup (migrated once per run).
export default mergeConfig(integrationConfig, {
  test: { globalSetup: ['../api/test/support/global-setup.ts'] },
});
