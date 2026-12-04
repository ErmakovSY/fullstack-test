// Component and unit tests for the web app: jsdom + Testing Library.
// Extends the Vite config (React plugin, @fena/source resolution) rather than the Node-oriented
// unitConfig from vitest.shared.ts, because the web app needs a DOM and *.test.tsx files.
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      exclude: ['**/node_modules/**', '**/dist/**'],
      setupFiles: ['./src/test/setup.ts'],
      css: false,
      restoreMocks: true,
      passWithNoTests: true,
    },
  }),
);
