// Playwright end-to-end tests against the full stack (web, api, worker, simulators).
// `pnpm test:e2e` (scripts/test-e2e.mjs) starts the stack or uses a running one and passes the
// E2E_* URLs. Defaults match the development ports, so `pnpm --filter @fena/e2e test:e2e` also
// works against a stack started by hand.
import { defineConfig, devices } from '@playwright/test';

const channel = process.env.E2E_BROWSER_CHANNEL; // e.g. "chrome" to use an installed Chrome

export default defineConfig({
  testDir: './tests',
  // The scenario waits for webhooks, the outbox, the email worker and the refund worker.
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  outputDir: 'test-results',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) },
    },
  ],
});
