// B2: schema, constraints and seed import against a real Postgres.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type DatabaseHandle,
  UNIQUE_VIOLATION,
  pgConstraint,
  pgErrorCode,
} from '../src/db/client.js';
import { countRows, importSeedData, loadSeedData } from '../src/db/seed.js';
import { openTestDatabase, resetTestData } from './support/database.js';

let handle: DatabaseHandle;

beforeAll(async () => {
  handle = await openTestDatabase();
});
afterAll(async () => {
  await handle.close();
});
beforeEach(async () => {
  await resetTestData(handle);
});

async function rejects(query: ReturnType<typeof sql>) {
  try {
    await handle.db.execute(query);
  } catch (error) {
    return { code: pgErrorCode(error), constraint: pgConstraint(error) };
  }
  throw new Error('query was expected to fail');
}

async function insertOrder(id: string, key: string) {
  await handle.db.execute(sql`
    INSERT INTO orders (id, order_number, customer_id, email, currency, delivery_country,
      subtotal_net, discount_total, vat_total, total, order_status, payment_status,
      expires_at, idempotency_key, request_hash)
    VALUES (${id}, ${'FO-' + key}, 'fx_gb_basic', 'gb.basic@fixtures.test', 'GBP', 'GB',
      1000, 0, 200, 1200, 'open', 'pending', now() + interval '10 minutes', ${key}, 'h')`);
}

describe('seed import', () => {
  it('loads provided data, fixtures and VAT rates', async () => {
    expect(await countRows(handle.db, 'customers')).toBe(11);
    expect(await countRows(handle.db, 'products')).toBe(21);
    expect(await countRows(handle.db, 'vat_rates')).toBe(4);
    const coupon = await handle.db.execute<{ max_uses: number; discount_percentage: number }>(
      sql`SELECT max_uses, discount_percentage FROM coupons WHERE customer_id = 'cus_005' AND code = 'GADGET12'`,
    );
    expect(coupon.rows[0]).toEqual({ max_uses: 1, discount_percentage: 12.5 });
  });

  it('is idempotent and keeps live state (stock, counters) on a re-run', async () => {
    await handle.db.execute(
      sql`UPDATE products SET in_stock = 7, stock_reserved = 2 WHERE id = 'fx_chair'`,
    );
    await handle.db.execute(
      sql`UPDATE customers SET completed_orders_count = 9 WHERE id = 'fx_gb_basic'`,
    );
    await importSeedData(handle.db, loadSeedData({ fixtures: true }));
    await importSeedData(handle.db, loadSeedData({ fixtures: true }));
    expect(await countRows(handle.db, 'coupons')).toBe(21);
    const product = await handle.db.execute(
      sql`SELECT in_stock, stock_reserved FROM products WHERE id = 'fx_chair'`,
    );
    expect(product.rows[0]).toEqual({ in_stock: 7, stock_reserved: 2 });
    const customer = await handle.db.execute(
      sql`SELECT completed_orders_count FROM customers WHERE id = 'fx_gb_basic'`,
    );
    expect(customer.rows[0]).toEqual({ completed_orders_count: 9 });
  });

  it('keeps coupon codes unique per customer, not globally', async () => {
    const rows = await handle.db.execute(
      sql`SELECT customer_id FROM coupons WHERE code = 'SHARED10' ORDER BY customer_id`,
    );
    expect(rows.rows).toEqual([{ customer_id: 'fx_coupons' }, { customer_id: 'fx_ie_eur' }]);
  });
});

describe('constraints', () => {
  it('matches emails exactly (case-sensitive unique key)', async () => {
    const upper = await handle.db.execute(
      sql`SELECT id FROM customers WHERE email = 'GB.BASIC@fixtures.test'`,
    );
    expect(upper.rowCount).toBe(0);
  });

  it('allows only one open payment attempt per order', async () => {
    const orderId = '11111111-1111-4111-8111-111111111111';
    await insertOrder(orderId, 'key-one-open');
    await handle.db.execute(
      sql`INSERT INTO payment_attempts (order_id, idempotency_key, amount, status) VALUES (${orderId}, 'a1', 1200, 'open')`,
    );
    const failure = await rejects(
      sql`INSERT INTO payment_attempts (order_id, idempotency_key, amount, status) VALUES (${orderId}, 'a2', 1200, 'processing')`,
    );
    expect(failure).toEqual({
      code: UNIQUE_VIOLATION,
      constraint: 'payment_attempts_one_open_per_order',
    });
    // A failed attempt frees the slot.
    await handle.db.execute(
      sql`UPDATE payment_attempts SET status = 'failed' WHERE idempotency_key = 'a1'`,
    );
    await handle.db.execute(
      sql`INSERT INTO payment_attempts (order_id, idempotency_key, amount, status) VALUES (${orderId}, 'a3', 1200, 'open')`,
    );
  });

  it('allows one active refund per attempt, and a new one after a failure', async () => {
    const orderId = '22222222-2222-4222-8222-222222222222';
    await insertOrder(orderId, 'key-refunds');
    const attempt = await handle.db.execute<{ id: string }>(
      sql`INSERT INTO payment_attempts (order_id, idempotency_key, amount, status) VALUES (${orderId}, 'r1', 1200, 'succeeded') RETURNING id`,
    );
    const attemptId = attempt.rows[0]?.id;
    const refund = (status: string) =>
      sql`INSERT INTO refunds (order_id, payment_attempt_id, kind, amount, status) VALUES (${orderId}, ${attemptId}, 'customer', 1200, ${status})`;
    await handle.db.execute(refund('failed'));
    await handle.db.execute(refund('pending'));
    expect(await rejects(refund('pending'))).toEqual({
      code: UNIQUE_VIOLATION,
      constraint: 'refunds_one_active_per_attempt',
    });
  });

  it('keeps order and payment status in agreement', async () => {
    const orderId = '33333333-3333-4333-8333-333333333333';
    await insertOrder(orderId, 'key-status');
    const failure = await rejects(
      sql`UPDATE orders SET payment_status = 'paid' WHERE id = ${orderId}`,
    );
    expect(failure.constraint).toBe('orders_status_pair_check');
  });

  it('never lets reserved stock go negative', async () => {
    const failure = await rejects(
      sql`UPDATE products SET stock_reserved = stock_reserved - 1 WHERE id = 'fx_chair'`,
    );
    expect(failure.constraint).toBe('products_stock_reserved_check');
  });

  it('numbers orders from a sequence', async () => {
    const first = await handle.db.execute<{ n: string }>(
      sql`SELECT nextval('order_number_seq')::text AS n`,
    );
    expect(Number(first.rows[0]?.n)).toBeGreaterThanOrEqual(100001);
  });
});
