#!/usr/bin/env node
// pnpm test:integration
//
// Runs every package's `test:integration` script (integration, provider and worker tests)
// against real Postgres, Redis and the simulators.
//
// TEST_INFRA=compose (default): start the Compose test profile (docker-compose.test.yml:
//   postgres-test on tmpfs :5433, redis-cache-test :6381, redis-queue-test :6382, plus the
//   shared payment-sim :4001 and email-sim :4002), wait until healthy, run the tests, then
//   remove only the containers this script started. KEEP_TEST_INFRA=1 keeps them.
// TEST_INFRA=external: use services that are already running (no Docker needed), taken from
//   TEST_DATABASE_URL, TEST_TEMPLATE_DATABASE_URL, TEST_REDIS_CACHE_URL, TEST_REDIS_QUEUE_URL,
//   PAYMENT_PROVIDER_URL and EMAIL_PROVIDER_URL (see .env.example and docs/handoff.md).
//
// Extra arguments are passed to each package's test command, e.g.
//   pnpm test:integration -- --reporter=verbose
import { loadDotEnv } from './lib/env.mjs';
import { compose, dockerAvailable, runInherit, withCleanup } from './lib/proc.mjs';
import { httpReady, postgresReady, redisReady, waitFor } from './lib/probes.mjs';

loadDotEnv();

const mode = (process.env.TEST_INFRA ?? 'compose').toLowerCase();
const keep = process.env.KEEP_TEST_INFRA === '1' || process.env.KEEP_TEST_INFRA === 'true';
const passthrough = process.argv.slice(2).filter((a) => a !== '--');

const TEST_SERVICES = ['postgres-test', 'redis-cache-test', 'redis-queue-test'];
const SIMULATORS = ['payment-sim', 'email-sim'];

function testEnv() {
  const env = { ...process.env };
  if (mode === 'compose') {
    // Addresses of the containers this script starts; they win over .env values.
    const pg = env.TEST_POSTGRES_PORT ?? '5433';
    const cache = env.TEST_REDIS_CACHE_PORT ?? '6381';
    const queue = env.TEST_REDIS_QUEUE_PORT ?? '6382';
    env.TEST_DATABASE_URL = `postgres://fena:fena@localhost:${pg}/fena_test`;
    env.TEST_TEMPLATE_DATABASE_URL = `postgres://fena:fena@localhost:${pg}/fena_test_template`;
    env.TEST_REDIS_CACHE_URL = `redis://localhost:${cache}/1`;
    env.TEST_REDIS_QUEUE_URL = `redis://localhost:${queue}/1`;
    // Simulators run in Docker and call the test API process on the host.
    env.TEST_WEBHOOK_HOST ??= 'host.docker.internal';
  } else {
    env.TEST_DATABASE_URL ??= 'postgres://fena:fena@localhost:5432/fena_test';
    env.TEST_TEMPLATE_DATABASE_URL ??= 'postgres://fena:fena@localhost:5432/fena_test_template';
    env.TEST_REDIS_CACHE_URL ??= 'redis://localhost:6379/1';
    env.TEST_REDIS_QUEUE_URL ??= 'redis://localhost:6380/1';
    // Simulators running on the host (pnpm dev:sims) reach the test API on localhost;
    // set TEST_WEBHOOK_HOST=host.docker.internal when they run in Docker.
    env.TEST_WEBHOOK_HOST ??= 'localhost';
  }
  env.PAYMENT_PROVIDER_URL ??= 'http://localhost:4001';
  env.PAYMENT_PROVIDER_PUBLIC_URL ??= env.PAYMENT_PROVIDER_URL;
  env.EMAIL_PROVIDER_URL ??= 'http://localhost:4002';

  // The process under test uses the test services only, whatever .env says for development.
  env.NODE_ENV = 'test';
  env.DATABASE_URL = env.TEST_DATABASE_URL;
  env.REDIS_CACHE_URL = env.TEST_REDIS_CACHE_URL;
  env.REDIS_QUEUE_URL = env.TEST_REDIS_QUEUE_URL;
  env.ORDER_EXPIRY_MS = env.TEST_ORDER_EXPIRY_MS ?? '2000';
  env.SWEEPER_INTERVAL_MS = env.TEST_SWEEPER_INTERVAL_MS ?? '1000';
  return env;
}

async function waitForExternal(env) {
  const targets = [
    ['postgres (TEST_DATABASE_URL)', () => postgresReady(env.TEST_DATABASE_URL)],
    ['redis-cache (TEST_REDIS_CACHE_URL)', () => redisReady(env.TEST_REDIS_CACHE_URL)],
    ['redis-queue (TEST_REDIS_QUEUE_URL)', () => redisReady(env.TEST_REDIS_QUEUE_URL)],
  ];
  for (const [label, check] of targets) {
    await waitFor(label, check, { timeoutMs: 30_000 });
    console.log(`[test:integration] ${label} ready`);
  }
  for (const [label, url] of [
    ['payment-sim', `${env.PAYMENT_PROVIDER_URL}/health`],
    ['email-sim', `${env.EMAIL_PROVIDER_URL}/health`],
  ]) {
    if (await httpReady(url)) console.log(`[test:integration] ${label} ready`);
    else
      console.warn(
        `[test:integration] WARNING: ${label} not reachable at ${url}; tests that need it will fail (start it with pnpm dev:sims or docker compose up -d ${label})`,
      );
  }
}

function runTests(env) {
  // One package at a time: packages share the test template database.
  return runInherit(
    'pnpm',
    [
      '-r',
      '--workspace-concurrency=1',
      '--if-present',
      'run',
      'test:integration',
      ...(passthrough.length ? ['--', ...passthrough] : []),
    ],
    { env },
  );
}

async function main() {
  const env = testEnv();
  console.log(`[test:integration] mode=${mode}`);

  if (mode === 'external') {
    await waitForExternal(env);
    return runTests(env);
  }
  if (mode !== 'compose')
    throw new Error(`TEST_INFRA must be "compose" or "external", got "${mode}"`);

  if (!dockerAvailable()) {
    throw new Error(
      'Docker is not available. Start Docker Desktop, or run against running services with TEST_INFRA=external (see docs/handoff.md).',
    );
  }
  const stack = compose({ file: 'docker-compose.test.yml', profiles: ['test'] });
  const targets = [...TEST_SERVICES, ...SIMULATORS];
  const alreadyRunning = new Set(stack.running());
  const started = targets.filter((s) => !alreadyRunning.has(s));

  return withCleanup(
    async () => {
      const upCode = await stack.up(targets, { env });
      if (upCode !== 0) {
        await stack.logs(targets, { env });
        throw new Error('test infrastructure did not become healthy');
      }
      await waitForExternal(env);
      return runTests(env);
    },
    async () => {
      if (keep) {
        console.log('[test:integration] KEEP_TEST_INFRA set, leaving test containers running');
        return;
      }
      console.log(`[test:integration] removing ${started.join(', ') || 'nothing'}`);
      await stack.remove(started, { env });
    },
  );
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`[test:integration] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
