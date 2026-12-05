// B5: payment start, webhooks and reconciliation against the real payment-sim (tab 5, section 4:
// integration and provider/webhook rows that do not need the worker).
import { type ApiError, type Order, type StartPaymentResponse } from '@fena/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computeSignature } from '../src/providers/webhook-signature.js';
import { expireOrder } from '../src/services/expiry.js';
import { reconcilePaymentAttempts } from '../src/services/reconciler.js';
import { FX, type TestApp, client, newKey, startTestApp } from './support/app.js';
import { CARDS, paymentSimUrl, waitFor } from './support/sims.js';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.reset();
});

const db = () => t.runtime.database.db;
async function one<T>(query: ReturnType<typeof sql>): Promise<T> {
  return (await db().execute(query)).rows[0] as T;
}
const stock = (id: string) =>
  one<{ in_stock: number; stock_reserved: number }>(
    sql`SELECT in_stock, stock_reserved FROM products WHERE id = ${id}`,
  );
const counters = (email: string) =>
  one<{ completed_orders_count: number; abandoned_orders_count: number }>(
    sql`SELECT completed_orders_count, abandoned_orders_count FROM customers WHERE email = ${email}`,
  );

async function createOrder(
  app: TestApp,
  email: string,
  lines: { productId: string; quantity: number }[],
  couponCode?: string,
): Promise<Order> {
  const c = client(app.app);
  const body = { email, lines, ...(couponCode ? { couponCode } : {}) };
  const preview = await c.post<{ expectedTotal: number }>('/api/v1/orders/preview', body);
  const res = await c.post<Order>(
    '/api/v1/orders',
    { ...body, expectedTotal: preview.body.expectedTotal },
    { 'idempotency-key': newKey('o') },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

const pay = (
  app: TestApp,
  order: Order,
  email: string,
  key = newKey('pay'),
  testCard?: 'success' | 'declined',
) =>
  client(app.app).post<StartPaymentResponse & ApiError>(
    `/api/v1/orders/${order.id}/payments`,
    testCard ? { testCard } : {},
    { 'x-customer-email': email, 'idempotency-key': key },
  );

const intentId = (checkoutUrl: string) => new URL(checkoutUrl).pathname.split('/').pop() ?? '';

const getOrder = (app: TestApp, order: Order, email: string) =>
  client(app.app).get<Order>(`/api/v1/orders/${order.id}`, { 'x-customer-email': email });

const waitForOrder = (
  app: TestApp,
  order: Order,
  email: string,
  check: (o: Order) => boolean,
  label: string,
) =>
  waitFor(label, async () => {
    const res = await getOrder(app, order, email);
    return check(res.body) ? res.body : null;
  });

/** A provider event signed with the account's secret, posted to our webhook endpoint. */
function signedWebhook(app: TestApp, event: object) {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  return app.app.inject({
    method: 'POST',
    url: '/webhooks/payments',
    headers: {
      'content-type': 'application/json',
      'fena-signature': `t=${timestamp},v1=${computeSignature(app.account.webhookSecret, timestamp, payload)}`,
    },
    payload,
  });
}

const succeededEvent = (
  intent: string,
  attemptId: string,
  orderId: string,
  eventId = newKey('evt'),
) => ({
  id: eventId,
  type: 'payment_intent.succeeded',
  created: Math.floor(Date.now() / 1000),
  data: {
    object: {
      object: 'payment_intent',
      id: intent,
      status: 'succeeded',
      amount: 1,
      currency: 'gbp',
      metadata: { order_id: orderId, attempt_id: attemptId },
      last_payment_error: null,
    },
  },
});

describe('starting a payment', () => {
  it('returns the hosted checkout with the order expiry, the return URL and the card shortcut', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const res = await pay(t, order, FX.gb, newKey(), 'declined');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      resumed: false,
      expiresAt: order.expiresAt,
      attempt: { status: 'open', amountMinor: 12_000 },
    });
    const url = new URL(res.body.checkoutUrl);
    expect(url.origin).toBe(paymentSimUrl());
    expect(url.searchParams.get('card')).toBe('declined');
    const intent = (await (
      await fetch(`${paymentSimUrl()}/v1/payment_intents/${intentId(res.body.checkoutUrl)}`, {
        headers: { authorization: `Bearer ${t.account.apiKey}` },
      })
    ).json()) as { return_url: string; expires_at: number; amount: number };
    expect(intent.return_url).toBe(`http://localhost:5173/orders/${order.id}`);
    expect(intent.expires_at).toBe(Math.floor(Date.parse(order.expiresAt) / 1000));
    expect(intent.amount).toBe(12_000);
  });

  it('a second Pay click (or tab) resumes the open checkout instead of creating a second payment', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const clicks = await Promise.all([
      pay(t, order, FX.gb),
      pay(t, order, FX.gb),
      pay(t, order, FX.gb),
    ]);
    expect(clicks.map((c) => c.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(clicks.map((c) => intentId(c.body.checkoutUrl))).size).toBe(1);
    expect(clicks.filter((c) => c.body.resumed)).toHaveLength(2);
    expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM payment_attempts`)).n).toBe(
      1,
    );
  });

  it('the same Idempotency-Key returns the same attempt; on another order it is a 409', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const key = newKey();
    const first = await pay(t, order, FX.gb, key);
    const again = await pay(t, order, FX.gb, key);
    expect(again.status).toBe(200);
    expect(again.body.attempt.id).toBe(first.body.attempt.id);
    const other = await createOrder(t, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    expect((await pay(t, other, FX.gb, key)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('refuses expired, paid, zero-total and foreign orders', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    expect((await pay(t, order, FX.ie)).status).toBe(404);
    await db().execute(
      sql`UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = ${order.id}`,
    );
    const expired = await pay(t, order, FX.gb);
    expect(expired.status).toBe(409);
    expect(expired.body).toMatchObject({
      code: 'ORDER_EXPIRED',
      details: { paymentStatus: 'expired' },
    });
    const free = await createOrder(
      t,
      FX.coupons,
      [{ productId: 'fx_mug', quantity: 1 }],
      'FREE100',
    );
    expect((await pay(t, free, FX.coupons)).body.code).toBe('ORDER_NOT_PAYABLE');
  });

  it('a provider timeout is retried with the same key and creates no second intent', async () => {
    const slow = await startTestApp({ paymentTimeoutMs: 400 });
    try {
      const order = await createOrder(slow, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
      await slow.sim.faults({ timeoutNext: { count: 1, hangMs: 1_200 } });
      const res = await pay(slow, order, FX.gb);
      expect(res.status).toBe(201);
      const again = await pay(slow, order, FX.gb);
      expect(intentId(again.body.checkoutUrl)).toBe(intentId(res.body.checkoutUrl));
    } finally {
      await slow.close();
    }
  });

  it('a provider outage is a 502 and a retry later resumes the same attempt', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    await t.sim.faults({ failNext: { count: 3, status: 503 } });
    const key = newKey();
    const down = await pay(t, order, FX.gb, key);
    expect(down.status).toBe(502);
    expect(down.body.code).toBe('PAYMENT_PROVIDER_ERROR');
    const retry = await pay(t, order, FX.gb, newKey());
    expect(retry.status).toBe(200);
    expect(retry.body.resumed).toBe(true);
    expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM payment_attempts`)).n).toBe(
      1,
    );
  });
});

describe('paying on the hosted checkout', () => {
  it('a success webhook pays the order with every side effect, once', async () => {
    await t.sim.faults({ webhooks: { duplicate: true } });
    const order = await createOrder(
      t,
      FX.coupons,
      [
        { productId: 'fx_chair', quantity: 2 },
        { productId: 'fx_backorder', quantity: 2 },
      ],
      'FURN15',
    );
    const started = await pay(t, order, FX.coupons);
    await t.sim.pay(intentId(started.body.checkoutUrl), CARDS.success);
    const paid = await waitForOrder(
      t,
      order,
      FX.coupons,
      (o) => o.paymentStatus === 'paid',
      'order paid',
    );
    expect(paid).toMatchObject({
      orderStatus: 'confirmed',
      availableActions: ['refund'],
      lastPaymentAttempt: { status: 'succeeded' },
    });
    expect(paid.paidAt).not.toBeNull();
    // Both deliveries of the duplicated webhook arrived; the second was ignored.
    await waitFor('both deliveries', async () => (await t.sim.events())[0]?.status === 'delivered');
    expect(await stock('fx_chair')).toEqual({ in_stock: 48, stock_reserved: 0 });
    expect(await stock('fx_backorder')).toEqual({ in_stock: -2, stock_reserved: 0 });
    expect((await counters(FX.coupons)).completed_orders_count).toBe(1);
    expect(
      (
        await one<{ status: string }>(
          sql`SELECT status FROM coupon_redemptions WHERE order_id = ${order.id}`,
        )
      ).status,
    ).toBe('redeemed');
    expect(
      (
        await one<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM outbox_events WHERE type = 'OrderPaid'`,
        )
      ).n,
    ).toBe(1);
    expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM webhook_events`)).n).toBe(
      1,
    );
  });

  it('a declined card is recorded, the order stays pending and can be paid again', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const first = await pay(t, order, FX.gb);
    await t.sim.pay(intentId(first.body.checkoutUrl), CARDS.declined);
    const declined = await waitForOrder(
      t,
      order,
      FX.gb,
      (o) => o.lastPaymentAttempt?.status === 'failed',
      'declined',
    );
    expect(declined).toMatchObject({
      paymentStatus: 'pending',
      availableActions: ['pay'],
      lastPaymentAttempt: { status: 'failed', failureReason: 'card_declined' },
    });
    expect((await stock('fx_chair')).stock_reserved).toBe(1);
    const second = await pay(t, order, FX.gb);
    expect(second.status).toBe(201);
    expect(intentId(second.body.checkoutUrl)).not.toBe(intentId(first.body.checkoutUrl));
    await t.sim.pay(intentId(second.body.checkoutUrl), CARDS.success);
    await waitForOrder(t, order, FX.gb, (o) => o.paymentStatus === 'paid', 'paid after retry');
  });

  it('rejects a webhook with an invalid signature and does not apply it', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/webhooks/payments',
      headers: {
        'content-type': 'application/json',
        'fena-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
      },
      payload: JSON.stringify(succeededEvent('pi_x', '00000000-0000-4000-8000-000000000000', 'x')),
    });
    expect(res.statusCode).toBe(401);
    expect(res.json<ApiError>().code).toBe('INVALID_SIGNATURE');
    const unsigned = await t.app.inject({
      method: 'POST',
      url: '/webhooks/payments',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(unsigned.statusCode).toBe(401);
    expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM webhook_events`)).n).toBe(
      0,
    );
  });

  it('a lost webhook is recovered by reconciliation', async () => {
    await t.sim.faults({ webhooks: { dropNext: 1 } });
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const started = await pay(t, order, FX.gb);
    await t.sim.pay(intentId(started.body.checkoutUrl), CARDS.success);
    await waitFor('event dropped', async () => (await t.sim.events())[0]?.status === 'dropped');
    expect((await getOrder(t, order, FX.gb)).body.paymentStatus).toBe('pending');
    const result = await reconcilePaymentAttempts(
      { db: db(), payments: t.runtime.deps.payments, queue: t.queue },
      { olderThanMs: 0 },
    );
    expect(result).toEqual({ checked: 1, updated: 1 });
    expect((await getOrder(t, order, FX.gb)).body.paymentStatus).toBe('paid');
    expect((await counters(FX.gb)).completed_orders_count).toBe(1);
    // Running it again changes nothing.
    expect(
      (
        await reconcilePaymentAttempts(
          { db: db(), payments: t.runtime.deps.payments, queue: t.queue },
          { olderThanMs: 0 },
        )
      ).checked,
    ).toBe(0);
  });

  it('a webhook whose processing fails is not acknowledged and is applied on redelivery', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const started = await pay(t, order, FX.gb);
    // Make the payment transaction fail once, as a crash or database error would.
    await db().execute(sql`
      CREATE OR REPLACE FUNCTION test_fail_payment() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected failure'; END $$`);
    await db().execute(sql`
      CREATE TRIGGER test_fail_payment BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION test_fail_payment()`);
    try {
      await t.sim.pay(intentId(started.body.checkoutUrl), CARDS.success);
      await waitFor('failed delivery', async () => {
        const [event] = await t.sim.events();
        return event && event.attempts >= 1 && event.status === 'pending';
      });
      expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM webhook_events`)).n).toBe(
        0,
      );
    } finally {
      await db().execute(sql`DROP TRIGGER IF EXISTS test_fail_payment ON orders`);
      await db().execute(sql`DROP FUNCTION IF EXISTS test_fail_payment()`);
    }
    // The simulator retries with backoff; the retry is applied.
    await waitForOrder(t, order, FX.gb, (o) => o.paymentStatus === 'paid', 'paid on redelivery');
    expect((await counters(FX.gb)).completed_orders_count).toBe(1);
  });

  it('a second successful payment on a paid order is refunded automatically, with no side effects', async () => {
    const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const started = await pay(t, order, FX.gb);
    await t.sim.pay(intentId(started.body.checkoutUrl), CARDS.success);
    await waitForOrder(t, order, FX.gb, (o) => o.paymentStatus === 'paid', 'paid');
    // A provider-side race left a second attempt that also succeeded.
    const second = await one<{ id: string }>(sql`
      INSERT INTO payment_attempts (order_id, idempotency_key, provider_intent_id, amount, status)
      VALUES (${order.id}, ${newKey('dup')}, 'pi_duplicate_test', 12000, 'canceled') RETURNING id`);
    const res = await signedWebhook(t, succeededEvent('pi_duplicate_test', second.id, order.id));
    expect(res.statusCode).toBe(200);
    expect((await getOrder(t, order, FX.gb)).body).toMatchObject({
      paymentStatus: 'paid',
      refund: null,
      automaticRefund: { status: 'pending', amountMinor: 12_000 },
    });
    expect(
      await one(
        sql`SELECT kind, status, amount FROM refunds WHERE payment_attempt_id = ${second.id}`,
      ),
    ).toEqual({
      kind: 'automatic',
      status: 'pending',
      amount: 12_000,
    });
    expect(
      (
        await one<{ needs_refund: boolean }>(
          sql`SELECT needs_refund FROM payment_attempts WHERE id = ${second.id}`,
        )
      ).needs_refund,
    ).toBe(true);
    expect((await counters(FX.gb)).completed_orders_count).toBe(1);
    expect(await stock('fx_chair')).toEqual({ in_stock: 49, stock_reserved: 0 });
    const refundJobs = await t.queue.queue.getJobs(['waiting', 'delayed', 'prioritized']);
    expect(refundJobs.some((job) => job.name === 'process-refund')).toBe(true);
  });
});

describe('pay vs expire race', () => {
  it('exactly one wins; a payment that loses to expiry is refunded automatically', async () => {
    for (let round = 0; round < 6; round += 1) {
      await t.reset();
      const order = await createOrder(t, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
      const started = await pay(t, order, FX.gb);
      await db().execute(sql`UPDATE orders SET expires_at = now() WHERE id = ${order.id}`);
      const [webhook] = await Promise.all([
        signedWebhook(
          t,
          succeededEvent(intentId(started.body.checkoutUrl), started.body.attempt.id, order.id),
        ),
        expireOrder(db(), order.id),
      ]);
      expect(webhook.statusCode).toBe(200);
      const final = await one<{ payment_status: string }>(
        sql`SELECT payment_status FROM orders WHERE id = ${order.id}`,
      );
      const refunds = await one<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM refunds WHERE kind = 'automatic'`,
      );
      const c = await counters(FX.gb);
      if (final.payment_status === 'paid') {
        expect(refunds.n).toBe(0);
        expect(await stock('fx_chair')).toEqual({ in_stock: 49, stock_reserved: 0 });
        expect(c).toEqual({ completed_orders_count: 1, abandoned_orders_count: 0 });
      } else {
        expect(final.payment_status).toBe('expired');
        expect(refunds.n).toBe(1);
        expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 0 });
        expect(c).toEqual({ completed_orders_count: 0, abandoned_orders_count: 1 });
      }
    }
  });
});

describe('late payment', () => {
  it('a payment that succeeds after expiry leaves the order expired and is refunded, with no restock or counter change', async () => {
    const short = await startTestApp({ orderExpiryMs: 1_500 });
    try {
      await short.reset();
      const order = await createOrder(short, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
      await short.sim.faults({ slowCardMs: 2_500 });
      const started = await pay(short, order, FX.gb);
      const result = await short.sim.pay(intentId(started.body.checkoutUrl), CARDS.slow);
      expect(result.status).toBe('processing');
      // Expiry happens on time, without waiting for the provider.
      await waitForOrder(short, order, FX.gb, (o) => o.paymentStatus === 'expired', 'expired');
      const db2 = short.runtime.database.db;
      await waitFor(
        'late success applied',
        async () => {
          const row = (
            await db2.execute<{ n: number }>(
              sql`SELECT count(*)::int AS n FROM refunds WHERE kind = 'automatic'`,
            )
          ).rows[0];
          return (row?.n ?? 0) === 1;
        },
        10_000,
      );
      const final = (await getOrder(short, order, FX.gb)).body;
      expect(final).toMatchObject({
        paymentStatus: 'expired',
        orderStatus: 'cancelled',
        lastPaymentAttempt: { status: 'succeeded' },
        refund: null,
        // The customer sees why they were charged and refunded.
        automaticRefund: { amountMinor: final.totals.totalMinor },
      });
      const stockRow = (
        await db2.execute(sql`SELECT in_stock, stock_reserved FROM products WHERE id = 'fx_chair'`)
      ).rows[0];
      expect(stockRow).toEqual({ in_stock: 50, stock_reserved: 0 });
      const c = (
        await db2.execute(
          sql`SELECT completed_orders_count, abandoned_orders_count FROM customers WHERE email = ${FX.gb}`,
        )
      ).rows[0];
      expect(c).toEqual({ completed_orders_count: 0, abandoned_orders_count: 1 });
    } finally {
      await short.close();
    }
  });
});
