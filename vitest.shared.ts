// Shared Vitest settings for every workspace package.
// Resolves workspace packages to their TypeScript sources through the "@fena/source"
// export condition, so tests never need a prior build of the dependencies.
import { defineConfig } from 'vitest/config';

export const sourceConditions = ['@fena/source'];

export default defineConfig({
  resolve: {
    conditions: [...sourceConditions, 'module', 'node', 'import', 'default'],
  },
  ssr: {
    resolve: {
      conditions: [...sourceConditions, 'module', 'node', 'import', 'default'],
      externalConditions: [...sourceConditions],
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts'],
    passWithNoTests: true,
  },
});
