// Refunds end to end (API + worker + payment-sim): tab 5, section 4, integration and provider rows.
import { type ApiError, type Order, type RefundResponse } from '@fena/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FX,
  type Stack,
  api,
  createOrder,
  newKey,
  one,
  paidOrder,
  paymentStatus,
  signedWebhook,
  startStack,
  waitFor,
} from './support/stack.js';

let s: Stack;

beforeAll(async () => {
  s = await startStack();
});
afterAll(async () => {
  await s.close();
});
beforeEach(async () => {
  await s.reset();
});

const refund = (order: Order, email: string, key = newKey('refund')) =>
  api(s).post<RefundResponse & ApiError>(
    `/api/v1/orders/${order.id}/refund`,
    {},
    { 'x-customer-email': email, 'idempotency-key': key },
  );
const stock = (id: string) =>
  one<{ in_stock: number; stock_reserved: number }>(
    s,
    sql`SELECT in_stock, stock_reserved FROM products WHERE id = ${id}`,
  );
const counters = (email: string) =>
  one<{ completed_orders_count: number; abandoned_orders_count: number }>(
    s,
    sql`SELECT completed_orders_count, abandoned_orders_count FROM customers WHERE email = ${email}`,
  );

describe('customer refunds', () => {
  it('refunds a paid order: restock, coupon released, completed −1', async () => {
    const { order } = await paidOrder(
      s,
      FX.coupons,
      [{ productId: 'fx_chair', quantity: 2 }],
      'PLAIN10',
    );
    expect(await stock('fx_chair')).toEqual({ in_stock: 48, stock_reserved: 0 });
    expect((await counters(FX.coupons)).completed_orders_count).toBe(1);

    const res = await refund(order, FX.coupons);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      refund: { status: 'pending', amountMinor: order.totals.totalMinor },
      order: { orderStatus: 'confirmed', paymentStatus: 'refund_pending', availableActions: [] },
    });
    await waitFor(
      'refunded',
      async () => (await paymentStatus(s, order.id)) === 'refunded',
      10_000,
    );
    const detail = await api(s).get<Order>(`/api/v1/orders/${order.id}`, {
      'x-customer-email': FX.coupons,
    });
    expect(detail.body).toMatchObject({ orderStatus: 'refunded', refund: { status: 'succeeded' } });
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 0 });
    expect((await counters(FX.coupons)).completed_orders_count).toBe(0);
    // The single-use coupon is available again.
    const again = await api(s).post<{ coupon: { status: string } }>('/api/v1/orders/preview', {
      email: FX.coupons,
      couponCode: 'PLAIN10',
      lines: [{ productId: 'fx_mug', quantity: 1 }],
    });
    expect(again.body.coupon.status).toBe('applied');
  });

  it('never takes completed orders below zero', async () => {
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    await s.t.runtime.database.db.execute(
      sql`UPDATE customers SET completed_orders_count = 0 WHERE email = ${FX.gb}`,
    );
    await refund(order, FX.gb);
    await waitFor(
      'refunded',
      async () => (await paymentStatus(s, order.id)) === 'refunded',
      10_000,
    );
    expect((await counters(FX.gb)).completed_orders_count).toBe(0);
  });

  it('is refused unless the order is paid', async () => {
    const order = await createOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    const res = await refund(order, FX.gb);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'REFUND_NOT_ALLOWED',
      details: { paymentStatus: 'pending' },
    });
    expect((await refund(order, FX.ie)).status).toBe(404);
  });

  it('requested twice (even concurrently) returns the same refund', async () => {
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    const [a, b] = await Promise.all([refund(order, FX.gb), refund(order, FX.gb)]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(a.body.refund.id).toBe(b.body.refund.id);
    const key = newKey('same');
    await waitFor(
      'refunded',
      async () => (await paymentStatus(s, order.id)) === 'refunded',
      10_000,
    );
    const later = await refund(order, FX.gb, key);
    expect(later.body.refund).toMatchObject({ id: a.body.refund.id, status: 'succeeded' });
    expect(await one(s, sql`SELECT count(*)::int AS n FROM refunds`)).toEqual({ n: 1 });
  });

  it('a permanent failure returns the order to paid with the reason; it can be requested again', async () => {
    await s.t.sim.faults({ failNextRefunds: 1 });
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const first = await refund(order, FX.gb);
    await waitFor(
      'back to paid',
      async () => {
        const row = await one<{ status: string }>(
          s,
          sql`SELECT status FROM refunds WHERE id = ${first.body.refund.id}`,
        );
        return row.status === 'failed';
      },
      10_000,
    );
    const detail = await api(s).get<Order>(`/api/v1/orders/${order.id}`, {
      'x-customer-email': FX.gb,
    });
    expect(detail.body).toMatchObject({
      paymentStatus: 'paid',
      availableActions: ['refund'],
      refund: { status: 'failed', failureReason: 'refund_declined_by_bank' },
    });
    expect(await stock('fx_chair')).toEqual({ in_stock: 49, stock_reserved: 0 });
    const second = await refund(order, FX.gb);
    expect(second.status).toBe(202);
    expect(second.body.refund.id).not.toBe(first.body.refund.id);
    await waitFor(
      'refunded',
      async () => (await paymentStatus(s, order.id)) === 'refunded',
      10_000,
    );
  });

  it('a transient provider error is retried until the refund goes through', async () => {
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    // The adapter retries 3 times per job run; 5 failures make the first job run fail too.
    await s.t.sim.faults({ failNext: { count: 5, status: 503 } });
    await refund(order, FX.gb);
    await waitFor(
      'refunded after retries',
      async () => (await paymentStatus(s, order.id)) === 'refunded',
      15_000,
    );
  });
});

describe('webhook edge cases', () => {
  it('an out-of-order failure after the success is ignored', async () => {
    const { order, intentId, attemptId } = await paidOrder(s, FX.gb, [
      { productId: 'fx_mug', quantity: 1 },
    ]);
    const res = await signedWebhook(s, {
      id: newKey('evt'),
      type: 'payment_intent.payment_failed',
      created: Math.floor(Date.now() / 1000) - 5,
      data: {
        object: {
          object: 'payment_intent',
          id: intentId,
          status: 'failed',
          amount: 1,
          currency: 'gbp',
          metadata: { order_id: order.id, attempt_id: attemptId },
          last_payment_error: { code: 'card_declined', message: 'declined' },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(await paymentStatus(s, order.id)).toBe('paid');
    expect(
      await one(
        s,
        sql`SELECT status, failure_reason FROM payment_attempts WHERE id = ${attemptId}`,
      ),
    ).toEqual({
      status: 'succeeded',
      failure_reason: null,
    });
  });

  it('a second successful payment on a paid order is refunded automatically by the worker', async () => {
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    // A second checkout that also succeeded at the provider (provider-side race).
    const intent = await s.t.runtime.deps.payments.createIntent({
      amount: order.totals.totalMinor,
      currency: 'GBP',
      expiresAt: new Date(Date.now() + 60_000),
      metadata: { order_id: order.id },
      returnUrl: null,
      idempotencyKey: newKey('dup'),
    });
    const second = await one<{ id: string }>(
      s,
      sql`
      INSERT INTO payment_attempts (order_id, idempotency_key, provider_intent_id, amount, status)
      VALUES (${order.id}, ${newKey('dup')}, ${intent.id}, ${order.totals.totalMinor}, 'canceled') RETURNING id`,
    );
    await s.t.sim.pay(intent.id, '4242424242424242');
    await waitFor(
      'duplicate refunded',
      async () => {
        const row = await one<{ status: string } | undefined>(
          s,
          sql`SELECT status FROM refunds WHERE payment_attempt_id = ${second.id}`,
        );
        return row?.status === 'succeeded';
      },
      10_000,
    );
    expect(await paymentStatus(s, order.id)).toBe('paid');
    expect((await counters(FX.gb)).completed_orders_count).toBe(1);
  });
});

describe('worker health', () => {
  it('answers /health and /ready', async () => {
    const health = await fetch(`http://127.0.0.1:${s.worker.port}/health`);
    expect(health.status).toBe(200);
    const ready = (await (await fetch(`http://127.0.0.1:${s.worker.port}/ready`)).json()) as {
      checks: object;
    };
    expect(ready.checks).toEqual({ database: 'up', redisQueue: 'up', workers: 'up' });
  });
});
