#!/usr/bin/env node
// pnpm test:e2e
//
// Runs the Playwright scenario (package in e2e/, owned by the frontend builder, script
// `test:e2e`) against the full stack.
//
// TEST_INFRA=compose (default): `docker compose --profile app up -d --build --wait` (postgres,
//   both Redis, simulators, migrate + seed, api, worker, web), run the tests, then stop and
//   remove only the containers this script started (data volumes are kept).
//   KEEP_TEST_INFRA=1 leaves the stack running.
// TEST_INFRA=external: the stack is already running; only wait for it and run the tests.
//
// The tests get E2E_BASE_URL, E2E_API_URL, E2E_PAYMENT_SIM_URL and E2E_EMAIL_SIM_URL.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadDotEnv, repoRoot } from './lib/env.mjs';
import { compose, dockerAvailable, runInherit, withCleanup } from './lib/proc.mjs';
import { httpReady, waitFor } from './lib/probes.mjs';

loadDotEnv();

const mode = (process.env.TEST_INFRA ?? 'compose').toLowerCase();
const keep = process.env.KEEP_TEST_INFRA === '1' || process.env.KEEP_TEST_INFRA === 'true';
const passthrough = process.argv.slice(2).filter((a) => a !== '--');

const STACK = [
  'postgres',
  'redis-cache',
  'redis-queue',
  'payment-sim',
  'email-sim',
  'api',
  'worker',
  'web',
];

function e2eEnv() {
  const env = { ...process.env };
  // The Playwright scenario uses the fixture customers (compose migrate service).
  env.SEED_FIXTURES = '1';
  env.E2E_BASE_URL ??= `http://localhost:${env.WEB_PORT ?? '5173'}`;
  env.E2E_API_URL ??= `http://localhost:${env.API_PORT ?? '3000'}`;
  env.E2E_PAYMENT_SIM_URL ??= `http://localhost:${env.PAYMENT_SIM_PORT ?? '4001'}`;
  env.E2E_EMAIL_SIM_URL ??= `http://localhost:${env.EMAIL_SIM_PORT ?? '4002'}`;
  return env;
}

async function waitForStack(env) {
  for (const [label, url] of [
    ['api', `${env.E2E_API_URL}/ready`],
    ['web', env.E2E_BASE_URL],
    ['payment-sim', `${env.E2E_PAYMENT_SIM_URL}/health`],
    ['email-sim', `${env.E2E_EMAIL_SIM_URL}/health`],
  ]) {
    await waitFor(`${label} at ${url}`, () => httpReady(url), { timeoutMs: 60_000 });
    console.log(`[test:e2e] ${label} ready`);
  }
}

function runTests(env) {
  return runInherit(
    'pnpm',
    ['--filter', './e2e', 'run', 'test:e2e', ...(passthrough.length ? ['--', ...passthrough] : [])],
    { env },
  );
}

async function main() {
  if (!existsSync(resolve(repoRoot, 'e2e', 'package.json'))) {
    console.log('[test:e2e] no e2e/ package yet (added by the frontend builder in F5); skipping');
    return 0;
  }
  const env = e2eEnv();
  console.log(`[test:e2e] mode=${mode}`);

  if (mode === 'external') {
    await waitForStack(env);
    return runTests(env);
  }
  if (mode !== 'compose')
    throw new Error(`TEST_INFRA must be "compose" or "external", got "${mode}"`);
  if (!dockerAvailable()) {
    throw new Error(
      'Docker is not available. Start Docker Desktop, or point the tests at a running stack with TEST_INFRA=external.',
    );
  }

  const stack = compose({ file: 'docker-compose.yml', profiles: ['app'] });
  const alreadyRunning = new Set(stack.running());
  const started = [...STACK, 'migrate'].filter((s) => !alreadyRunning.has(s));

  return withCleanup(
    async () => {
      // Name long-running services only; migrate starts as a dependency of api and worker.
      const upCode = await stack.up(STACK, { env });
      if (upCode !== 0) {
        await stack.logs(STACK, { env });
        throw new Error('the stack did not become healthy');
      }
      await waitForStack(env);
      return runTests(env);
    },
    async () => {
      if (keep) {
        console.log('[test:e2e] KEEP_TEST_INFRA set, leaving the stack running');
        return;
      }
      console.log(`[test:e2e] removing ${started.join(', ') || 'nothing'}`);
      // Containers only: named volumes (development data) are kept.
      await stack.remove(started, { env });
    },
  );
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`[test:e2e] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
