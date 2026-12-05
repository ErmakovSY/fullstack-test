// B4: customer lookup, catalogue, preview, order creation, list and detail, against real
// Postgres and Redis (tab 5, section 4, integration rows).
import {
  type ApiError,
  type CustomerLookupResponse,
  type Order,
  type OrderListResponse,
  type OrderPreviewResponse,
  type ProductListResponse,
  OrderSchema,
  OrderPreviewResponseSchema,
  ProductListResponseSchema,
} from '@fena/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FX, type TestApp, client, newKey, startTestApp } from './support/app.js';

let t: TestApp;
let api: ReturnType<typeof client>;

beforeAll(async () => {
  t = await startTestApp();
  api = client(t.app);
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

type Body = {
  email: string;
  lines: { productId: string; quantity: number }[];
  couponCode?: string | null;
  deliveryCountry?: 'GB' | 'IE';
};

const preview = (body: Body) =>
  api.post<OrderPreviewResponse & ApiError>('/api/v1/orders/preview', body);

/** Previews, then creates with the previewed total. */
async function placeOrder(body: Body, key = newKey('order')) {
  const p = await preview(body);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return api.post<Order & ApiError>(
    '/api/v1/orders',
    { ...body, expectedTotal: p.body.expectedTotal },
    { 'idempotency-key': key },
  );
}

describe('customer lookup', () => {
  it('matches the email exactly: another letter case is an unknown customer', async () => {
    const ok = await api.post<CustomerLookupResponse>('/api/v1/customers/lookup', { email: FX.gb });
    expect(ok.status).toBe(200);
    expect(ok.body.customer).toMatchObject({
      id: 'fx_gb_basic',
      orderCurrency: 'GBP',
      deliveryCountry: 'GB',
    });
    const upper = await api.post<ApiError>('/api/v1/customers/lookup', {
      email: FX.gb.toUpperCase(),
    });
    expect(upper.status).toBe(404);
    expect(upper.body.code).toBe('CUSTOMER_NOT_FOUND');
    // An unknown email never creates an order either.
    const created = await api.post<ApiError>(
      '/api/v1/orders',
      {
        email: 'Gb.Basic@fixtures.test',
        lines: [{ productId: 'fx_chair', quantity: 1 }],
        expectedTotal: 12_000,
      },
      { 'idempotency-key': newKey() },
    );
    expect(created.body.code).toBe('CUSTOMER_NOT_FOUND');
    expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM orders`)).n).toBe(0);
  });

  it('returns coupons with basket-independent reasons', async () => {
    const res = await api.post<CustomerLookupResponse>('/api/v1/customers/lookup', {
      email: FX.coupons,
    });
    const byCode = Object.fromEntries(res.body.coupons.map((c) => [c.code, c]));
    expect(byCode.PLAIN10).toMatchObject({ unavailableReason: null, usesRemaining: 1, maxUses: 1 });
    expect(byCode.OLD30?.unavailableReason).toBe('EXPIRED');
    expect(byCode.FUTURE?.unavailableReason).toBe('NOT_STARTED');
    expect(byCode.BAD150?.unavailableReason).toBe('INVALID_COUPON');
    expect(byCode.MULTI2).toMatchObject({ maxUses: 2, usesRemaining: 2 });
  });
});

describe('catalogue', () => {
  it('prices in the currency with a VAT-inclusive estimate for the delivery country', async () => {
    const gb = await api.get<ProductListResponse>(
      '/api/v1/products?currency=GBP&deliveryCountry=GB',
    );
    expect(gb.status).toBe(200);
    expect(gb.headers['cache-control']).toContain('max-age=30');
    ProductListResponseSchema.parse(gb.body);
    const byId = Object.fromEntries(gb.body.items.map((p) => [p.id, p]));
    expect(byId.fx_chair).toMatchObject({
      unitNetMinor: 10_000,
      vatRateBps: 2000,
      unitGrossEstimateMinor: 12_000,
      purchasable: true,
    });
    expect(byId.fx_eur_only).toMatchObject({
      unitNetMinor: null,
      purchasable: false,
      unavailableReason: 'NO_PRICE_IN_CURRENCY',
    });
    expect(byId.fx_out_of_stock).toMatchObject({ stockLevel: 'out_of_stock', purchasable: false });
    expect(byId.fx_backorder).toMatchObject({ stockLevel: 'backorder', purchasable: true });
    expect(byId.fx_zero_rated).toMatchObject({ taxCategory: 'zero', vatRateBps: 0 });
    const ie = await api.get<ProductListResponse>(
      '/api/v1/products?currency=GBP&deliveryCountry=IE',
    );
    expect(ie.body.items.find((p) => p.id === 'fx_chair')).toMatchObject({
      vatRateBps: 2300,
      unitGrossEstimateMinor: 12_300,
    });
  });

  it('serves the second call from the cache without querying the database', async () => {
    await api.get('/api/v1/products?currency=GBP&deliveryCountry=GB');
    await api.get('/api/v1/products?currency=EUR&deliveryCountry=IE');
    await api.get('/api/v1/products/fx_chair?currency=GBP&deliveryCountry=GB');
    expect(t.runtime.deps.catalog.dbReads).toBe(1);
  });

  it('answers 404 for an unknown product and 400 for a bad currency', async () => {
    expect(
      (await api.get<ApiError>('/api/v1/products/nope?currency=GBP&deliveryCountry=GB')).body.code,
    ).toBe('PRODUCT_NOT_FOUND');
    expect(
      (await api.get<ApiError>('/api/v1/products?currency=USD&deliveryCountry=GB')).status,
    ).toBe(400);
  });
});

describe('catalogue with redis-cache down', () => {
  it('still answers from the database', async () => {
    const down = await startTestApp({ cache: 'down' });
    try {
      const res = await client(down.app).get<ProductListResponse>(
        '/api/v1/products?currency=GBP&deliveryCountry=GB',
      );
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeGreaterThan(5);
      const quote = await client(down.app).post<OrderPreviewResponse>('/api/v1/orders/preview', {
        email: FX.gb,
        lines: [{ productId: 'fx_chair', quantity: 1 }],
      });
      expect(quote.body.expectedTotal).toBe(12_000);
    } finally {
      await down.close();
    }
  });
});

describe('preview', () => {
  it('prices GB, IE and a GB customer shipping to IE', async () => {
    const gb = await preview({ email: FX.gb, lines: [{ productId: 'fx_chair', quantity: 2 }] });
    expect(gb.body.totals).toEqual({
      subtotalNetMinor: 20_000,
      discountTotalMinor: 0,
      vatTotalMinor: 4_000,
      totalMinor: 24_000,
    });
    const ie = await preview({ email: FX.ie, lines: [{ productId: 'fx_chair', quantity: 1 }] });
    expect(ie.body).toMatchObject({
      currency: 'EUR',
      deliveryCountry: 'IE',
      expectedTotal: 14_145,
    }); // 11500 + 2645
    const override = await preview({
      email: FX.gbToIe,
      deliveryCountry: 'IE',
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(override.body).toMatchObject({
      currency: 'GBP',
      deliveryCountry: 'IE',
      expectedTotal: 12_300,
    });
    OrderPreviewResponseSchema.parse(override.body);
  });

  it('merges repeated lines and computes zero-rated VAT per line', async () => {
    const res = await preview({
      email: FX.gb,
      lines: [
        { productId: 'fx_mug', quantity: 1 },
        { productId: 'fx_zero_rated', quantity: 1 },
        { productId: 'fx_mug', quantity: 2 },
      ],
    });
    expect(res.body.lines.map((l) => [l.productId, l.quantity, l.vatMinor])).toEqual([
      ['fx_mug', 3, 630],
      ['fx_zero_rated', 1, 0],
    ]);
  });

  it('reports a rejected coupon with its reason instead of failing, and evaluates every coupon', async () => {
    const res = await preview({
      email: FX.coupons,
      couponCode: 'ELEC20',
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(res.status).toBe(200);
    expect(res.body.coupon).toEqual({
      code: 'ELEC20',
      status: 'rejected',
      reason: 'CATEGORY_MISMATCH',
      discountMinor: 0,
    });
    expect(res.body.totals.discountTotalMinor).toBe(0);
    const options = Object.fromEntries(res.body.couponOptions.map((o) => [o.code, o]));
    expect(options.FURN15).toMatchObject({ eligible: true, discountMinor: 1_500 });
    expect(options.CAP50).toMatchObject({ eligible: true, discountMinor: 1_000 });
    expect(options.MIN50).toMatchObject({ eligible: true });
    expect(options.OLD30).toMatchObject({ eligible: false, reason: 'EXPIRED' });
    expect(options.BAD150).toMatchObject({ eligible: false, reason: 'INVALID_COUPON' });
    const notMine = await preview({
      email: FX.gb,
      couponCode: 'PLAIN10',
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(notMine.body.coupon?.reason).toBe('COUPON_NOT_FOUND');
  });

  it('flags insufficient stock and refuses products without a price in the currency', async () => {
    const short = await preview({
      email: FX.gb,
      lines: [{ productId: 'fx_last_one', quantity: 2 }],
    });
    expect(short.body.lines[0]?.insufficientStock).toBe(true);
    const bad = await preview({
      email: FX.gb,
      lines: [
        { productId: 'fx_eur_only', quantity: 1 },
        { productId: 'ghost', quantity: 1 },
      ],
    });
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({
      code: 'PRODUCT_NOT_PURCHASABLE',
      details: {
        products: [
          { productId: 'fx_eur_only', reason: 'NO_PRICE_IN_CURRENCY' },
          { productId: 'ghost', reason: 'UNKNOWN_PRODUCT' },
        ],
      },
    });
  });

  it('rejects a merged quantity above 99 with 400', async () => {
    const res = await preview({
      email: FX.gb,
      lines: [
        { productId: 'fx_mug', quantity: 50 },
        { productId: 'fx_mug', quantity: 50 },
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });
});

describe('order creation', () => {
  it('creates an open order, reserves stock and the coupon, and queues the expiry job', async () => {
    const res = await placeOrder({
      email: FX.coupons,
      couponCode: 'FURN15',
      lines: [{ productId: 'fx_chair', quantity: 2 }],
    });
    expect(res.status).toBe(201);
    const order = OrderSchema.parse(res.body);
    expect(order).toMatchObject({
      orderStatus: 'open',
      paymentStatus: 'pending',
      availableActions: ['pay'],
      coupon: { code: 'FURN15' },
    });
    expect(order.orderNumber).toMatch(/^FO-\d{6,}$/);
    expect(order.totals).toEqual({
      subtotalNetMinor: 20_000,
      discountTotalMinor: 3_000,
      vatTotalMinor: 3_400,
      totalMinor: 20_400,
    });
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 2 });
    const redemption = await one<{ status: string }>(
      sql`SELECT status FROM coupon_redemptions WHERE order_id = ${order.id}`,
    );
    expect(redemption.status).toBe('reserved');
    const job = await t.queue.queue.getJob(order.id);
    expect(job?.name).toBe('expire-order');
    expect(await job?.isDelayed()).toBe(true);
  });

  it('a double-submitted order returns the same order and reserves stock once', async () => {
    const key = newKey('double');
    const body = {
      email: FX.gb,
      lines: [{ productId: 'fx_chair', quantity: 1 }],
      expectedTotal: 12_000,
    };
    const [a, b] = await Promise.all([
      api.post<Order>('/api/v1/orders', body, { 'idempotency-key': key }),
      api.post<Order>('/api/v1/orders', body, { 'idempotency-key': key }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id);
    expect((await stock('fx_chair')).stock_reserved).toBe(1);
    const reused = await api.post<ApiError>(
      '/api/v1/orders',
      { ...body, lines: [{ productId: 'fx_chair', quantity: 2 }], expectedTotal: 24_000 },
      { 'idempotency-key': key },
    );
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('requires an Idempotency-Key', async () => {
    const res = await api.post<ApiError>('/api/v1/orders', {
      email: FX.gb,
      lines: [{ productId: 'fx_chair', quantity: 1 }],
      expectedTotal: 12_000,
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { issues: [{ path: ['headers', 'idempotency-key'] }] },
    });
  });

  it('a total changed since the preview returns PRICE_CHANGED with the new figures', async () => {
    const res = await api.post<ApiError>(
      '/api/v1/orders',
      { email: FX.gb, lines: [{ productId: 'fx_chair', quantity: 1 }], expectedTotal: 11_999 },
      { 'idempotency-key': newKey() },
    );
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'PRICE_CHANGED',
      details: { preview: { expectedTotal: 12_000 } },
    });
    expect((await stock('fx_chair')).stock_reserved).toBe(0);
  });

  it('refuses out-of-stock products, allows backorder (on hand may go below zero later)', async () => {
    const out = await api.post<ApiError>(
      '/api/v1/orders',
      {
        email: FX.gb,
        lines: [{ productId: 'fx_out_of_stock', quantity: 1 }],
        expectedTotal: 3_600,
      },
      { 'idempotency-key': newKey() },
    );
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({
      code: 'OUT_OF_STOCK',
      details: { productIds: ['fx_out_of_stock'] },
    });
    const back = await placeOrder({
      email: FX.gb,
      lines: [{ productId: 'fx_backorder', quantity: 3 }],
    });
    expect(back.status).toBe(201);
    expect(await stock('fx_backorder')).toEqual({ in_stock: 0, stock_reserved: 3 });
  });

  it('rejects a coupon on create with 422 and its reason', async () => {
    const res = await api.post<ApiError>(
      '/api/v1/orders',
      {
        email: FX.coupons,
        couponCode: 'OLD30',
        lines: [{ productId: 'fx_chair', quantity: 1 }],
        expectedTotal: 12_000,
      },
      { 'idempotency-key': newKey() },
    );
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'COUPON_REJECTED',
      details: { couponCode: 'OLD30', reason: 'EXPIRED' },
    });
  });

  it('a zero-total order (100% coupon) is confirmed at once with the payment side effects', async () => {
    const res = await placeOrder({
      email: FX.coupons,
      couponCode: 'FREE100',
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      availableActions: [],
      totals: { totalMinor: 0 },
    });
    expect(res.body.paidAt).not.toBeNull();
    expect(await stock('fx_chair')).toEqual({ in_stock: 49, stock_reserved: 0 });
    expect((await counters(FX.coupons)).completed_orders_count).toBe(1);
    expect(
      (
        await one<{ status: string }>(
          sql`SELECT status FROM coupon_redemptions WHERE order_id = ${res.body.id}`,
        )
      ).status,
    ).toBe('redeemed');
    // Paid, so the single-use coupon is used up (not merely held).
    const again = await preview({
      email: FX.coupons,
      couponCode: 'FREE100',
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(again.body.coupon?.reason).toBe('USAGE_LIMIT_REACHED');
    expect((await one<{ type: string }>(sql`SELECT type FROM outbox_events`)).type).toBe(
      'OrderPaid',
    );
    expect(await t.queue.queue.getJob(res.body.id)).toBeUndefined();
  });
});

describe('concurrency', () => {
  it('two (five) concurrent orders for the last item: exactly one succeeds', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        api.post<Order & ApiError>(
          '/api/v1/orders',
          {
            email: FX.gb,
            lines: [{ productId: 'fx_last_one', quantity: 1 }],
            expectedTotal: 24_000,
          },
          { 'idempotency-key': newKey('last') },
        ),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(
      results.filter((r) => r.status === 409).every((r) => r.body.code === 'OUT_OF_STOCK'),
    ).toBe(true);
    expect(await stock('fx_last_one')).toEqual({ in_stock: 1, stock_reserved: 1 });
  });

  it('concurrent orders for the last coupon use: exactly one gets it', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        api.post<Order & ApiError>(
          '/api/v1/orders',
          {
            email: FX.coupons,
            couponCode: 'PLAIN10',
            lines: [{ productId: 'fx_mug', quantity: 1 }],
            expectedTotal: 1_134,
          },
          { 'idempotency-key': newKey('coupon') },
        ),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 422, 422, 422]);
    expect(
      results
        .filter((r) => r.status === 422)
        .every(
          (r) =>
            (r.body as ApiError & { details: { reason: string } }).details.reason ===
            'COUPON_RESERVED',
        ),
    ).toBe(true);
    expect(
      (
        await one<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM coupon_redemptions WHERE status = 'reserved'`,
        )
      ).n,
    ).toBe(1);
  });

  it('a multi-use coupon (maxUses 2) allows exactly two orders', async () => {
    const total = (
      await preview({
        email: FX.coupons,
        couponCode: 'MULTI2',
        lines: [{ productId: 'fx_mug', quantity: 1 }],
      })
    ).body.expectedTotal;
    expect(total).toBe(1_196); // 1050 − 53 = 997 net, VAT 199.4 → 199
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        api.post<Order>(
          '/api/v1/orders',
          {
            email: FX.coupons,
            couponCode: 'MULTI2',
            lines: [{ productId: 'fx_mug', quantity: 1 }],
            expectedTotal: total,
          },
          { 'idempotency-key': newKey('multi') },
        ),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 422]);
  });

  it('orders with the same products in a different order complete without deadlock', async () => {
    const lines = [
      [
        { productId: 'fx_chair', quantity: 1 },
        { productId: 'fx_mug', quantity: 1 },
        { productId: 'fx_laptop', quantity: 1 },
      ],
      [
        { productId: 'fx_laptop', quantity: 1 },
        { productId: 'fx_mug', quantity: 1 },
        { productId: 'fx_chair', quantity: 1 },
      ],
    ];
    const total = (await preview({ email: FX.gb, lines: lines[0] ?? [] })).body.expectedTotal;
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        api.post<Order>(
          '/api/v1/orders',
          { email: FX.gb, lines: lines[i % 2], expectedTotal: total },
          { 'idempotency-key': newKey('dl') },
        ),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect((await stock('fx_chair')).stock_reserved).toBe(12);
  });
});

describe('list, detail and expiry on read', () => {
  it("another customer's email cannot read the order", async () => {
    const created = await placeOrder({
      email: FX.gb,
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    const mine = await api.get<Order>(`/api/v1/orders/${created.body.id}`, {
      'x-customer-email': FX.gb,
    });
    expect(mine.status).toBe(200);
    const other = await api.get<ApiError>(`/api/v1/orders/${created.body.id}`, {
      'x-customer-email': FX.ie,
    });
    expect(other.status).toBe(404);
    expect(other.body.code).toBe('ORDER_NOT_FOUND');
    const unknown = await api.get<ApiError>(`/api/v1/orders/${created.body.id}`, {
      'x-customer-email': 'nobody@x.test',
    });
    expect(unknown.status).toBe(404);
    const list = await api.get<OrderListResponse>('/api/v1/orders', { 'x-customer-email': FX.ie });
    expect(list.body.items).toEqual([]);
  });

  it('an overdue order read before the job runs is shown as expired, with its effects applied', async () => {
    const created = await placeOrder({
      email: FX.coupons,
      couponCode: 'PLAIN10',
      lines: [{ productId: 'fx_chair', quantity: 2 }],
    });
    await db().execute(
      sql`UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = ${created.body.id}`,
    );
    const res = await api.get<Order>(`/api/v1/orders/${created.body.id}`, {
      'x-customer-email': FX.coupons,
    });
    expect(res.body).toMatchObject({
      orderStatus: 'cancelled',
      paymentStatus: 'expired',
      availableActions: [],
    });
    expect(await stock('fx_chair')).toEqual({ in_stock: 50, stock_reserved: 0 });
    expect((await counters(FX.coupons)).abandoned_orders_count).toBe(1);
    // The single-use coupon is available again after expiry.
    const again = await placeOrder({
      email: FX.coupons,
      couponCode: 'PLAIN10',
      lines: [{ productId: 'fx_mug', quantity: 1 }],
    });
    expect(again.status).toBe(201);
    // Reading twice does not count twice.
    await api.get(`/api/v1/orders/${created.body.id}`, { 'x-customer-email': FX.coupons });
    expect((await counters(FX.coupons)).abandoned_orders_count).toBe(1);
  });

  it('a single-use coupon held by an unpaid order is reported as reserved, not used', async () => {
    expect(
      (
        await placeOrder({
          email: FX.coupons,
          couponCode: 'PLAIN10',
          lines: [{ productId: 'fx_mug', quantity: 1 }],
        })
      ).status,
    ).toBe(201);
    const second = await preview({
      email: FX.coupons,
      couponCode: 'PLAIN10',
      lines: [{ productId: 'fx_mug', quantity: 1 }],
    });
    expect(second.body.coupon?.reason).toBe('COUPON_RESERVED');
    const lookup = await api.post<CustomerLookupResponse>('/api/v1/customers/lookup', {
      email: FX.coupons,
    });
    expect(lookup.body.coupons.find((c) => c.code === 'PLAIN10')).toMatchObject({
      usesRemaining: 0,
      unavailableReason: 'COUPON_RESERVED',
    });
  });

  it('lists newest first with cursor pagination and expires overdue orders in the list', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(
        (await placeOrder({ email: FX.gb, lines: [{ productId: 'fx_mug', quantity: i + 1 }] })).body
          .id,
      );
    }
    await db().execute(
      sql`UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = ${ids[4] ?? ''}`,
    );
    const first = await api.get<OrderListResponse>('/api/v1/orders?limit=2', {
      'x-customer-email': FX.gb,
    });
    expect(first.body.items.map((o) => o.id)).toEqual([ids[4], ids[3]]);
    expect(first.body.items[0]).toMatchObject({ paymentStatus: 'expired', itemCount: 5 });
    const second = await api.get<OrderListResponse>(
      `/api/v1/orders?limit=2&cursor=${first.body.nextCursor ?? ''}`,
      { 'x-customer-email': FX.gb },
    );
    const third = await api.get<OrderListResponse>(
      `/api/v1/orders?limit=2&cursor=${second.body.nextCursor ?? ''}`,
      { 'x-customer-email': FX.gb },
    );
    expect([...second.body.items, ...third.body.items].map((o) => o.id)).toEqual([
      ids[2],
      ids[1],
      ids[0],
    ]);
    expect(third.body.nextCursor).toBeNull();
  });
});

describe('VAT rates at runtime', () => {
  it('a rate change applies to new orders without a restart; existing orders keep their snapshot', async () => {
    const before = await placeOrder({
      email: FX.gb,
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(before.body.totals.vatTotalMinor).toBe(2_000);
    const unauthorized = await api.put<ApiError>('/api/v1/internal/vat-rates', { rates: [] });
    expect(unauthorized.status).toBe(400);
    const now = new Date(Date.now() - 1000).toISOString();
    const update = await api.put(
      '/api/v1/internal/vat-rates',
      {
        rates: [
          {
            country: 'GB',
            taxCategory: 'standard',
            rateBps: 2000,
            validFrom: '2000-01-01T00:00:00.000Z',
            validTo: now,
          },
          { country: 'GB', taxCategory: 'standard', rateBps: 2500, validFrom: now, validTo: null },
        ],
      },
      { 'x-internal-token': 'test-internal-token' },
    );
    expect(update.status).toBe(200);
    const after = await placeOrder({
      email: FX.gb,
      lines: [{ productId: 'fx_chair', quantity: 1 }],
    });
    expect(after.body.totals.vatTotalMinor).toBe(2_500);
    const old = await api.get<Order>(`/api/v1/orders/${before.body.id}`, {
      'x-customer-email': FX.gb,
    });
    expect(old.body.lines[0]?.vatRateBps).toBe(2000);
    expect(old.body.totals.totalMinor).toBe(12_000);
    const wrongToken = await api.put<ApiError>(
      '/api/v1/internal/vat-rates',
      {
        rates: [{ country: 'GB', taxCategory: 'zero', rateBps: 0, validFrom: now, validTo: null }],
      },
      { 'x-internal-token': 'nope' },
    );
    expect(wrongToken.body.code).toBe('UNAUTHORIZED');
  });
});

describe('HTTP behaviour', () => {
  it('echoes a valid X-Request-Id, generates one otherwise, and puts it in error bodies', async () => {
    const echoed = await api.get<ApiError>('/api/v1/orders/not-a-uuid', {
      'x-customer-email': FX.gb,
      'x-request-id': 'req-123',
    });
    expect(echoed.headers['x-request-id']).toBe('req-123');
    expect(echoed.body).toMatchObject({ code: 'VALIDATION_ERROR', requestId: 'req-123' });
    const generated = await api.get('/health');
    expect(String(generated.headers['x-request-id'])).toMatch(/^[0-9a-f-]{36}$/);
    expect((await api.get<ApiError>('/api/v1/nope')).body.code).toBe('NOT_FOUND');
  });

  it('allows the web origin and the custom headers in CORS preflight', async () => {
    const res = await t.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/orders',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-customer-email,idempotency-key',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(String(res.headers['access-control-allow-headers']).toLowerCase()).toContain(
      'idempotency-key',
    );
    const actual = await t.app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(String(actual.headers['access-control-expose-headers']).toLowerCase()).toContain(
      'x-request-id',
    );
  });

  it('is ready when the database and both Redis instances answer', async () => {
    const ready = await api.get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({
      status: 'ready',
      checks: { database: 'up', redisCache: 'up', redisQueue: 'up' },
    });
  });
});

describe('rate limiting', () => {
  it('answers 429 with Retry-After once the limit is reached; health checks are not limited', async () => {
    const limited = await startTestApp({ rateLimitMax: 3 });
    try {
      const c = client(limited.app);
      const url = '/api/v1/products?currency=GBP&deliveryCountry=GB';
      for (let i = 0; i < 3; i += 1) expect((await c.get(url)).status).toBe(200);
      const blocked = await c.get<ApiError>(url);
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      const body = blocked.body as Extract<ApiError, { code: 'RATE_LIMITED' }>;
      expect(body.code).toBe('RATE_LIMITED');
      expect(body.details.retryAfterSeconds).toBe(Number(blocked.headers['retry-after']));
      expect((await c.get('/health')).status).toBe(200);
    } finally {
      await limited.close();
    }
  });
});
