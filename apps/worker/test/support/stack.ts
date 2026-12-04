// Worker integration tests: the real API (test app) plus a real worker on the same per-worker
// database, queue prefix and simulator accounts. Email goes to a dedicated email-sim account.
import { randomBytes } from 'node:crypto';
import { type ApiError, type Order, type StartPaymentResponse } from '@fena/shared';
import { sql } from 'drizzle-orm';
import { NotificationQueue } from '@fena/api/lib';
import { computeSignature } from '../../../api/src/providers/webhook-signature.js';
import { type TestApp, client, newKey, startTestApp } from '../../../api/test/support/app.js';
import { requireEnv } from '../../../api/test/support/env.js';
import { waitFor } from '../../../api/test/support/sims.js';
import { loadWorkerConfig } from '../../src/config.js';
import { type RunningWorker, type WorkerHooks, startWorker } from '../../src/worker.js';

export { CARDS, waitFor } from '../../../api/test/support/sims.js';
export { FX, newKey } from '../../../api/test/support/app.js';

const emailSimUrl = () => requireEnv('EMAIL_PROVIDER_URL').replace(/\/$/, '');

export interface Stack {
  t: TestApp;
  worker: RunningWorker;
  emailKey: string;
  hooks: WorkerHooks;
  notifications: NotificationQueue;
  reset(): Promise<void>;
  close(): Promise<void>;
}

async function emailAdmin<T>(key: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`${emailSimUrl()}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return (await response.json()) as T;
}

export async function startStack(
  options: { orderExpiryMs?: number; sweeperIntervalMs?: number; relayLoop?: boolean } = {},
): Promise<Stack> {
  const t = await startTestApp({ orderExpiryMs: options.orderExpiryMs ?? 60_000 });
  const emailKey = `em_test_it_${randomBytes(8).toString('hex')}`;
  await emailAdmin('', '/_sim/accounts', { apiKey: emailKey });
  const hooks: WorkerHooks = {};
  const config = loadWorkerConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    HOST: '127.0.0.1',
    WORKER_HEALTH_PORT: '0',
    DATABASE_URL: t.config.DATABASE_URL,
    REDIS_QUEUE_URL: t.config.REDIS_QUEUE_URL,
    QUEUE_PREFIX: t.config.QUEUE_PREFIX,
    PAYMENT_PROVIDER_URL: t.config.PAYMENT_PROVIDER_URL,
    PAYMENT_PROVIDER_API_KEY: t.config.PAYMENT_PROVIDER_API_KEY,
    EMAIL_PROVIDER_URL: emailSimUrl(),
    EMAIL_PROVIDER_API_KEY: emailKey,
    EMAIL_PROVIDER_TIMEOUT_MS: '1000',
    SWEEPER_INTERVAL_MS: String(options.sweeperIntervalMs ?? 1_000),
    RECONCILER_INTERVAL_MS: '600000',
    OUTBOX_POLL_MS: '100',
    RETRY_BASE_MS: '100',
    EMAIL_MAX_ATTEMPTS: '5',
  });
  const worker = await startWorker(config, { hooks, relayLoop: options.relayLoop ?? true });
  const notifications = new NotificationQueue(config.REDIS_QUEUE_URL, config.QUEUE_PREFIX);
  return {
    t,
    worker,
    emailKey,
    hooks,
    notifications,
    reset: async () => {
      delete hooks.crashAfterEmailSend;
      delete hooks.crashAfterOutboxEnqueue;
      await t.reset();
      await notifications.queue.obliterate({ force: true });
      await emailAdmin(emailKey, '/_sim/reset', {});
      await worker.schedule();
    },
    close: async () => {
      await worker.close();
      await notifications.close();
      await t.close();
    },
  };
}

export const emailSim = (stack: Stack) => ({
  faults: (faults: object) => emailAdmin(stack.emailKey, '/_sim/faults', faults),
  messages: () =>
    emailAdmin<{ id: string; to: string; subject: string; html: string; text: string | null }[]>(
      stack.emailKey,
      '/_sim/messages',
    ),
});

export const db = (stack: Stack) => stack.t.runtime.database.db;

export async function one<T>(stack: Stack, query: ReturnType<typeof sql>): Promise<T> {
  return (await db(stack).execute(query)).rows[0] as T;
}

export async function createOrder(
  stack: Stack,
  email: string,
  lines: { productId: string; quantity: number }[],
  couponCode?: string,
): Promise<Order> {
  const api = client(stack.t.app);
  const body = { email, lines, ...(couponCode ? { couponCode } : {}) };
  const preview = await api.post<{ expectedTotal: number }>('/api/v1/orders/preview', body);
  const res = await api.post<Order>(
    '/api/v1/orders',
    { ...body, expectedTotal: preview.body.expectedTotal },
    { 'idempotency-key': newKey('o') },
  );
  if (res.status !== 201) throw new Error(`order not created: ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function startPayment(
  stack: Stack,
  order: Order,
  email: string,
): Promise<{ intentId: string; attemptId: string }> {
  const res = await client(stack.t.app).post<StartPaymentResponse & ApiError>(
    `/api/v1/orders/${order.id}/payments`,
    {},
    { 'x-customer-email': email, 'idempotency-key': newKey('pay') },
  );
  if (res.status !== 201) throw new Error(`payment not started: ${JSON.stringify(res.body)}`);
  return {
    intentId: new URL(res.body.checkoutUrl).pathname.split('/').pop() ?? '',
    attemptId: res.body.attempt.id,
  };
}

/** Creates an order and pays it on the hosted checkout with the success card. */
export async function paidOrder(
  stack: Stack,
  email: string,
  lines: { productId: string; quantity: number }[],
  couponCode?: string,
) {
  const order = await createOrder(stack, email, lines, couponCode);
  const { intentId, attemptId } = await startPayment(stack, order, email);
  await stack.t.sim.pay(intentId, '4242424242424242');
  await waitFor('order paid', async () => (await paymentStatus(stack, order.id)) === 'paid');
  return { order, intentId, attemptId };
}

export async function paymentStatus(stack: Stack, orderId: string): Promise<string> {
  return (
    await one<{ payment_status: string }>(
      stack,
      sql`SELECT payment_status FROM orders WHERE id = ${orderId}`,
    )
  ).payment_status;
}

export async function notification(stack: Stack, orderId: string) {
  return one<{ status: string; attempts: number; last_error: string | null } | undefined>(
    stack,
    sql`SELECT status, attempts, last_error FROM notifications WHERE order_id = ${orderId}`,
  );
}

/** A provider event signed with the account's secret, posted to the API's webhook endpoint. */
export async function signedWebhook(
  stack: Stack,
  event: object,
): Promise<{ statusCode: number; body: string }> {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const response = await stack.t.app.inject({
    method: 'POST',
    url: '/webhooks/payments',
    headers: {
      'content-type': 'application/json',
      'fena-signature': `t=${timestamp},v1=${computeSignature(stack.t.account.webhookSecret, timestamp, payload)}`,
    },
    payload,
  });
  return { statusCode: response.statusCode, body: response.body };
}

export const api = (stack: Stack) => client(stack.t.app);
