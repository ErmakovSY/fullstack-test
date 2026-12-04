// Boots the real API for integration tests: the worker's own database, Redis key prefix, queue
// prefix and payment-sim account (webhooks come back to this process on a real port).
import { type AddressInfo } from 'node:net';
import { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { Redis } from 'ioredis';
import { type Config, loadConfig } from '../../src/config.js';
import { Cache } from '../../src/infra/cache.js';
import { BullJobQueue } from '../../src/infra/queue.js';
import { type Runtime, buildApp, createRuntime } from '../../src/server.js';
import { ensureWorkerDatabase, resetTestData } from './database.js';
import { requireEnv, workerId } from './env.js';
import {
  type PaymentSimAccount,
  paymentSim,
  paymentSimUrl,
  registerPaymentAccount,
  webhookHost,
} from './sims.js';

export interface TestApp {
  app: FastifyInstance;
  runtime: Runtime;
  config: Config;
  queue: BullJobQueue;
  account: PaymentSimAccount;
  sim: ReturnType<typeof paymentSim>;
  baseUrl: string;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export interface TestAppOptions {
  orderExpiryMs?: number;
  paymentTimeoutMs?: number;
  /** 'down': a cache pointing at a closed port (Redis-down fallback). */
  cache?: 'real' | 'down';
  /** Requests per window; 0 disables (default for tests). */
  rateLimitMax?: number;
}

export async function startTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const id = workerId();
  const databaseUrl = await ensureWorkerDatabase();
  const account = await registerPaymentAccount(null);
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: databaseUrl,
    DATABASE_POOL_MAX: '20',
    REDIS_CACHE_URL: requireEnv('TEST_REDIS_CACHE_URL'),
    REDIS_QUEUE_URL: requireEnv('TEST_REDIS_QUEUE_URL'),
    CACHE_KEY_PREFIX: `test:w${id}:`,
    QUEUE_PREFIX: `test-w${id}`,
    WEB_ORIGIN: 'http://localhost:5173',
    INTERNAL_API_TOKEN: 'test-internal-token',
    ORDER_EXPIRY_MS: String(options.orderExpiryMs ?? 60_000),
    PAYMENT_PROVIDER_URL: paymentSimUrl(),
    PAYMENT_PROVIDER_API_KEY: account.apiKey,
    PAYMENT_PROVIDER_TIMEOUT_MS: String(options.paymentTimeoutMs ?? 5_000),
    PAYMENT_WEBHOOK_SECRET: account.webhookSecret,
    PAYMENT_RETURN_URL: 'http://localhost:5173/orders/{orderId}',
    RATE_LIMIT_MAX: String(options.rateLimitMax ?? 0),
    RATE_LIMIT_WINDOW_MS: '60000',
  });
  const queue = new BullJobQueue(config.REDIS_QUEUE_URL, config.QUEUE_PREFIX);
  const cache =
    options.cache === 'down'
      ? new Cache('redis://127.0.0.1:1/0', config.CACHE_KEY_PREFIX)
      : new Cache(config.REDIS_CACHE_URL, config.CACHE_KEY_PREFIX);
  const runtime = createRuntime(config, { queue, cache });
  await cache.ready();
  const app = buildApp(runtime.deps);
  await app.listen({ port: 0, host: '0.0.0.0' });
  const port = (app.server.address() as AddressInfo).port;
  // Now that the port is known, point the simulator account's webhooks at this process.
  await registerPaymentAccountWebhook(account, `http://${webhookHost()}:${port}/webhooks/payments`);
  const sim = paymentSim(account);

  const raw = new Redis(config.REDIS_CACHE_URL);
  const reset = async () => {
    await resetTestData(runtime.database);
    const keys = await raw.keys(`${config.CACHE_KEY_PREFIX}*`);
    if (keys.length) await raw.del(...keys);
    await queue.queue.obliterate({ force: true });
    await runtime.deps.vat.invalidate();
    runtime.deps.catalog.dbReads = 0;
    await sim.reset();
  };

  return {
    app,
    runtime,
    config,
    queue,
    account,
    sim,
    baseUrl: `http://127.0.0.1:${port}`,
    reset,
    close: async () => {
      await app.close();
      raw.disconnect();
      await runtime.close();
    },
  };
}

async function registerPaymentAccountWebhook(account: PaymentSimAccount, webhookUrl: string) {
  const response = await fetch(`${paymentSimUrl()}/_sim/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      apiKey: account.apiKey,
      webhookUrl,
      webhookSecret: account.webhookSecret,
    }),
  });
  if (!response.ok) throw new Error(`could not update the simulator account: ${response.status}`);
}

export interface Reply<T> {
  status: number;
  headers: LightMyRequestResponse['headers'];
  body: T;
}

/** Small JSON client over app.inject; callers name the contract type of the body. */
export function client(app: FastifyInstance) {
  const call = async <T>(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    options: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Reply<T>> => {
    const response = await app.inject({
      method,
      url,
      headers: {
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...options.headers,
      },
      ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
    });
    return {
      status: response.statusCode,
      headers: response.headers,
      body: (response.body ? JSON.parse(response.body) : null) as T,
    };
  };
  return {
    get: <T>(url: string, headers?: Record<string, string>) =>
      call<T>('GET', url, headers ? { headers } : {}),
    post: <T>(url: string, body?: unknown, headers?: Record<string, string>) =>
      call<T>('POST', url, { body: body ?? {}, ...(headers ? { headers } : {}) }),
    put: <T>(url: string, body: unknown, headers?: Record<string, string>) =>
      call<T>('PUT', url, { body, ...(headers ? { headers } : {}) }),
  };
}

/** Fixture customers (infra/seed/fixtures.json). */
export const FX = {
  gb: 'gb.basic@fixtures.test',
  ie: 'ie.eur@fixtures.test',
  gbToIe: 'gb.to.ie@fixtures.test',
  counters: 'counters@fixtures.test',
  coupons: 'coupons@fixtures.test',
} as const;

let keySeq = 0;
export const newKey = (label = 'k') =>
  `${label}-${Date.now()}-${(keySeq += 1)}-${Math.random().toString(36).slice(2, 8)}`;
