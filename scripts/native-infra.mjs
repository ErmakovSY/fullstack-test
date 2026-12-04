#!/usr/bin/env node
// No-Docker mode: run the same infrastructure as docker-compose.yml on natively
// installed Postgres 16 and redis-server 7 (Linux: cloud workspaces, CI without Docker).
// It applies the SAME files the containers use:
//   infra/postgres/init/01-init.sql   roles and databases (fena_dev, fena_test, fena_test_template)
//   infra/redis/redis-cache.conf      allkeys-lru, no persistence   -> port 6379
//   infra/redis/redis-queue.conf      noeviction, append-only       -> port 6380
//
// Usage: node scripts/native-infra.mjs [up|status|down]   (pnpm infra:native [-- status|down])
// Environment (optional): NATIVE_PG_VERSION (16), NATIVE_PG_CLUSTER (main),
// DATABASE_URL, REDIS_CACHE_URL, REDIS_QUEUE_URL (ports are taken from these URLs).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadDotEnv, repoRoot } from './lib/env.mjs';
import {
  endpointOf,
  postgresReady,
  redisCommand,
  redisConfig,
  redisReady,
  waitFor,
} from './lib/probes.mjs';

loadDotEnv();

const PG_VERSION = process.env.NATIVE_PG_VERSION ?? '16';
const PG_CLUSTER = process.env.NATIVE_PG_CLUSTER ?? 'main';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://fena:fena@localhost:5432/fena_dev';
const stateDir = resolve(repoRoot, '.native-infra');

const redisInstances = [
  {
    name: 'redis-cache',
    url: process.env.REDIS_CACHE_URL ?? 'redis://localhost:6379/0',
    conf: resolve(repoRoot, 'infra/redis/redis-cache.conf'),
    expect: { 'maxmemory-policy': 'allkeys-lru', appendonly: 'no' },
  },
  {
    name: 'redis-queue',
    url: process.env.REDIS_QUEUE_URL ?? 'redis://localhost:6380/0',
    conf: resolve(repoRoot, 'infra/redis/redis-queue.conf'),
    expect: { 'maxmemory-policy': 'noeviction', appendonly: 'yes' },
  },
];

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (res.error) throw new Error(`${cmd}: ${res.error.message}`);
  return res;
}

/** Run a command as the postgres OS user (root: runuser; others: sudo -n). */
function asPostgres(cmd, args, opts) {
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const isPg = process.env.USER === 'postgres';
  if (isPg) return run(cmd, args, opts);
  if (isRoot) return run('runuser', ['-u', 'postgres', '--', cmd, ...args], opts);
  return run('sudo', ['-n', '-u', 'postgres', cmd, ...args], opts);
}

async function postgresUp() {
  if (!(await postgresReady(DATABASE_URL))) {
    console.log(`[postgres] starting cluster ${PG_VERSION}/${PG_CLUSTER}`);
    const res = run('pg_ctlcluster', [PG_VERSION, PG_CLUSTER, 'start']);
    if (res.status !== 0) throw new Error(`pg_ctlcluster start failed:\n${res.stderr}`);
  }
  await waitFor('postgres', () => postgresReady(DATABASE_URL), { timeoutMs: 30_000 });

  console.log('[postgres] applying infra/postgres/init/01-init.sql');
  const sql = readFileSync(resolve(repoRoot, 'infra/postgres/init/01-init.sql'), 'utf8');
  const { port } = endpointOf(DATABASE_URL, 5432);
  const res = asPostgres('psql', ['-X', '-q', '-p', String(port), '-d', 'postgres'], {
    input: sql,
  });
  if (res.status !== 0) throw new Error(`init SQL failed:\n${res.stderr}`);
}

async function redisUp(instance) {
  if (await redisReady(instance.url)) {
    console.log(`[${instance.name}] already running`);
    return;
  }
  const { port } = endpointOf(instance.url, 6379);
  const dir = resolve(stateDir, instance.name);
  mkdirSync(dir, { recursive: true });
  console.log(`[${instance.name}] starting on port ${port} with ${instance.conf}`);
  const res = run('redis-server', [
    instance.conf,
    '--port',
    String(port),
    '--bind',
    '127.0.0.1',
    '--dir',
    dir,
    '--daemonize',
    'yes',
    '--pidfile',
    resolve(dir, 'redis.pid'),
    '--logfile',
    resolve(dir, 'redis.log'),
  ]);
  if (res.status !== 0) throw new Error(`redis-server failed:\n${res.stderr}${res.stdout}`);
  await waitFor(instance.name, () => redisReady(instance.url), { timeoutMs: 15_000 });
}

async function status() {
  let ok = true;
  const pgUp = await postgresReady(DATABASE_URL);
  console.log(
    `[postgres] ${pgUp ? 'accepting connections' : 'DOWN'} (${DATABASE_URL.replace(/:[^:@/]+@/, ':***@')})`,
  );
  if (pgUp) {
    const res = run('psql', [
      DATABASE_URL,
      '-X',
      '-A',
      '-t',
      '-c',
      "select datname || ' template=' || datistemplate from pg_database where datname like 'fena%' order by 1",
    ]);
    if (res.status === 0) {
      const dbs = res.stdout.trim().split('\n');
      for (const line of dbs) console.log(`  ${line}`);
      for (const db of ['fena_dev', 'fena_test', 'fena_test_template']) {
        if (!dbs.some((l) => l.startsWith(`${db} `))) {
          ok = false;
          console.log(`  MISSING ${db}`);
        }
      }
    } else {
      ok = false;
      console.log(`  cannot log in as fena: ${res.stderr.trim()}`);
    }
  } else ok = false;

  for (const instance of redisInstances) {
    if (!(await redisReady(instance.url))) {
      ok = false;
      console.log(`[${instance.name}] DOWN (${instance.url})`);
      continue;
    }
    const parts = [];
    for (const [key, want] of Object.entries(instance.expect)) {
      const got = await redisConfig(instance.url, key);
      if (got !== want) ok = false;
      parts.push(`${key}=${got}${got === want ? '' : ` (expected ${want})`}`);
    }
    console.log(`[${instance.name}] PONG (${instance.url}) ${parts.join(' ')}`);
  }
  return ok;
}

async function down() {
  for (const instance of redisInstances) {
    if (await redisReady(instance.url)) {
      console.log(`[${instance.name}] shutting down`);
      await redisCommand(instance.url, ['SHUTDOWN']).catch(() => {});
    }
  }
  console.log(`[postgres] stopping cluster ${PG_VERSION}/${PG_CLUSTER}`);
  run('pg_ctlcluster', [PG_VERSION, PG_CLUSTER, 'stop']);
}

const command = process.argv[2] ?? 'up';
try {
  if (process.platform === 'win32') {
    throw new Error(
      'native mode is for Linux without Docker; on Windows use `docker compose up -d`',
    );
  }
  if (command === 'up') {
    await postgresUp();
    for (const instance of redisInstances) await redisUp(instance);
    process.exitCode = (await status()) ? 0 : 1;
  } else if (command === 'status') {
    process.exitCode = (await status()) ? 0 : 1;
  } else if (command === 'down') {
    await down();
  } else {
    throw new Error(`unknown command "${command}" (use up, status or down)`);
  }
} catch (err) {
  console.error(`native-infra: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
