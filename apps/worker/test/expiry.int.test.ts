// Worker: expiry with the short test timeout, sweeper recovery, expiry while the provider is
// down, and the late-payment refund end to end (tab 5, section 4, worker and provider rows).
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CARDS,
  FX,
  type Stack,
  createOrder,
  one,
  paymentStatus,
  startPayment,
  startStack,
  waitFor,
} from './support/stack.js';

let s: Stack;

beforeAll(async () => {
  s = await startStack({ orderExpiryMs: 2_000 });
});
afterAll(async () => {
  await s.close();
});
beforeEach(async () => {
  await s.reset();
});

const stock = (id: string) =>
  one<{ in_stock: number; stock_reserved: number }>(
    s,
    sql`SELECT in_stock, stock_reserved FROM products WHERE id = ${id}`,
  );

describe('expiry', () => {
  it('expires an unpaid order after the configured timeout, without any request', async () => {
    const order = await createOrder(
      s,
      FX.coupons,
      [{ productId: 'fx_chair', quantity: 2 }],
      'PLAIN10',
    );
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 2 });
    // Only the database is read here: no API call that could expire it on read.
    await waitFor(
      'expired by the delayed job',
      async () => (await paymentStatus(s, order.id)) === 'expired',
      8_000,
    );
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 0 });
    expect(
      await one(s, sql`SELECT status FROM coupon_redemptions WHERE order_id = ${order.id}`),
    ).toEqual({ status: 'released' });
    expect(
      await one(s, sql`SELECT abandoned_orders_count FROM customers WHERE email = ${FX.coupons}`),
    ).toEqual({
      abandoned_orders_count: 1,
    });
  });

  it('the sweeper expires the order when the delayed job is lost', async () => {
    const order = await createOrder(s, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const job = await s.t.queue.queue.getJob(order.id);
    expect(job).toBeDefined();
    await job?.remove();
    expect(await s.t.queue.queue.getJob(order.id)).toBeUndefined();
    await waitFor(
      'expired by the sweeper',
      async () => (await paymentStatus(s, order.id)) === 'expired',
      8_000,
    );
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 0 });
  });

  it('expires on time while the provider is down; the checkout is cancelled once it is back', async () => {
    const order = await createOrder(s, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    const { intentId, attemptId } = await startPayment(s, order, FX.gb);
    await s.t.sim.faults({ failNext: { count: 1_000, status: 503 } });
    await waitFor(
      'expired despite the outage',
      async () => (await paymentStatus(s, order.id)) === 'expired',
      8_000,
    );
    await s.t.sim.faults({});
    await waitFor(
      'checkout cancelled after recovery',
      async () => (await s.t.sim.intent(intentId)).status === 'canceled',
      15_000,
    );
    await waitFor('attempt cancelled', async () => {
      const row = await one<{ status: string }>(
        s,
        sql`SELECT status FROM payment_attempts WHERE id = ${attemptId}`,
      );
      return row.status === 'canceled';
    });
  });
});

describe('late payment', () => {
  it('succeeds after expiry: order stays expired, the payment is refunded, no restock or counter change', async () => {
    const order = await createOrder(s, FX.gb, [{ productId: 'fx_chair', quantity: 1 }]);
    await s.t.sim.faults({ slowCardMs: 3_500 });
    const { intentId } = await startPayment(s, order, FX.gb);
    expect((await s.t.sim.pay(intentId, CARDS.slow)).status).toBe('processing');
    await waitFor(
      'expired on time',
      async () => (await paymentStatus(s, order.id)) === 'expired',
      8_000,
    );
    await waitFor(
      'automatic refund settled',
      async () => {
        const row = await one<{ status: string } | undefined>(
          s,
          sql`SELECT status FROM refunds WHERE kind = 'automatic'`,
        );
        return row?.status === 'succeeded';
      },
      15_000,
    );
    expect(await paymentStatus(s, order.id)).toBe('expired');
    expect(
      await one(
        s,
        sql`SELECT needs_refund, status FROM payment_attempts WHERE order_id = ${order.id}`,
      ),
    ).toEqual({
      needs_refund: true,
      status: 'succeeded',
    });
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 0 });
    expect(
      await one(
        s,
        sql`SELECT completed_orders_count, abandoned_orders_count FROM customers WHERE email = ${FX.gb}`,
      ),
    ).toEqual({ completed_orders_count: 0, abandoned_orders_count: 1 });
    // No confirmation email for a payment that did not go through.
    expect(await one(s, sql`SELECT count(*)::int AS n FROM outbox_events`)).toEqual({ n: 0 });
  });
});
