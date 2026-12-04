import { describe, expect, it } from 'vitest';
import {
  CreateOrderRequestSchema,
  CustomerHeadersSchema,
  CustomerIdempotentHeadersSchema,
  CustomerLookupRequestSchema,
  MinorUnitsSchema,
  OrderListQuerySchema,
  OrderPreviewRequestSchema,
  ProductListQuerySchema,
  StartPaymentRequestSchema,
  UpdateVatRatesRequestSchema,
  mergeOrderLines,
} from '../src/index.js';

const preview = (overrides: Record<string, unknown> = {}) => ({
  email: 'alice@example.com',
  lines: [{ productId: 'prod-desk', quantity: 2 }],
  ...overrides,
});

describe('money', () => {
  it('accepts only integer minor units', () => {
    expect(MinorUnitsSchema.safeParse(0).success).toBe(true);
    expect(MinorUnitsSchema.safeParse(27_599).success).toBe(true);
    expect(MinorUnitsSchema.safeParse(275.99).success).toBe(false);
    expect(MinorUnitsSchema.safeParse(-1).success).toBe(false);
    expect(MinorUnitsSchema.safeParse('27599').success).toBe(false);
  });
});

describe('email', () => {
  it('keeps letter case (matching is exact) and rejects malformed addresses', () => {
    expect(CustomerLookupRequestSchema.parse({ email: 'Alice@Example.com' }).email).toBe(
      'Alice@Example.com',
    );
    expect(CustomerLookupRequestSchema.safeParse({ email: 'not-an-email' }).success).toBe(false);
    expect(CustomerLookupRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('order preview and create requests', () => {
  it('accepts a minimal request; coupon and delivery country are optional', () => {
    expect(OrderPreviewRequestSchema.parse(preview())).toEqual(preview());
    expect(OrderPreviewRequestSchema.safeParse(preview({ couponCode: null })).success).toBe(true);
    expect(
      OrderPreviewRequestSchema.safeParse(preview({ couponCode: 'FURN10', deliveryCountry: 'IE' }))
        .success,
    ).toBe(true);
  });

  it('accepts only GB and IE as delivery country', () => {
    expect(OrderPreviewRequestSchema.safeParse(preview({ deliveryCountry: 'FR' })).success).toBe(
      false,
    );
    expect(OrderPreviewRequestSchema.safeParse(preview({ deliveryCountry: 'gb' })).success).toBe(
      false,
    );
  });

  it('requires 1 to 99 whole units per line and at least one line', () => {
    const qty = (quantity: unknown) =>
      OrderPreviewRequestSchema.safeParse(preview({ lines: [{ productId: 'p', quantity }] }))
        .success;
    expect(qty(1)).toBe(true);
    expect(qty(99)).toBe(true);
    expect(qty(0)).toBe(false);
    expect(qty(100)).toBe(false);
    expect(qty(1.5)).toBe(false);
    expect(qty('2')).toBe(false);
    expect(OrderPreviewRequestSchema.safeParse(preview({ lines: [] })).success).toBe(false);
  });

  it('checks the merged quantity of repeated lines against the 99 limit', () => {
    const lines = (a: number, b: number) => [
      { productId: 'p', quantity: a },
      { productId: 'other', quantity: 5 },
      { productId: 'p', quantity: b },
    ];
    expect(OrderPreviewRequestSchema.safeParse(preview({ lines: lines(49, 50) })).success).toBe(
      true,
    );
    const result = OrderPreviewRequestSchema.safeParse(preview({ lines: lines(50, 50) }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('product p');
  });

  it('merges repeated lines keeping first-seen order', () => {
    expect(
      mergeOrderLines([
        { productId: 'b', quantity: 1 },
        { productId: 'a', quantity: 2 },
        { productId: 'b', quantity: 3 },
      ]),
    ).toEqual([
      { productId: 'b', quantity: 4 },
      { productId: 'a', quantity: 2 },
    ]);
  });

  it('create needs the expectedTotal from the preview, as integer minor units', () => {
    expect(CreateOrderRequestSchema.safeParse(preview({ expectedTotal: 27_599 })).success).toBe(
      true,
    );
    expect(CreateOrderRequestSchema.safeParse(preview()).success).toBe(false);
    expect(CreateOrderRequestSchema.safeParse(preview({ expectedTotal: 275.99 })).success).toBe(
      false,
    );
  });
});

describe('headers', () => {
  it('requires a well-formed Idempotency-Key', () => {
    const headers = (key: string) =>
      CustomerIdempotentHeadersSchema.safeParse({
        'x-customer-email': 'alice@example.com',
        'idempotency-key': key,
      }).success;
    expect(headers('0b9c5f2e-7d1a-4c3b-9e8f-1a2b3c4d5e6f')).toBe(true);
    expect(headers('order:abc_123.v2')).toBe(true);
    expect(headers('short')).toBe(false);
    expect(headers('has spaces in it')).toBe(false);
    expect(headers('x'.repeat(129))).toBe(false);
  });

  it('requires the customer email header on order reads', () => {
    expect(CustomerHeadersSchema.safeParse({}).success).toBe(false);
    expect(CustomerHeadersSchema.safeParse({ 'x-customer-email': 'a@b.co' }).success).toBe(true);
  });
});

describe('query strings', () => {
  it('order list: limit is coerced from the query string, defaults to 20, max 50', () => {
    expect(OrderListQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(OrderListQuerySchema.parse({ limit: '5', cursor: 'abc' })).toEqual({
      limit: 5,
      cursor: 'abc',
    });
    expect(OrderListQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(OrderListQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });

  it('catalogue needs a currency and a delivery country', () => {
    expect(
      ProductListQuerySchema.safeParse({ currency: 'GBP', deliveryCountry: 'IE' }).success,
    ).toBe(true);
    expect(
      ProductListQuerySchema.safeParse({ currency: 'USD', deliveryCountry: 'GB' }).success,
    ).toBe(false);
    expect(ProductListQuerySchema.safeParse({ currency: 'GBP' }).success).toBe(false);
  });
});

describe('payment and internal requests', () => {
  it('start payment takes an optional test card shortcut', () => {
    expect(StartPaymentRequestSchema.safeParse({}).success).toBe(true);
    expect(StartPaymentRequestSchema.safeParse({ testCard: 'declined' }).success).toBe(true);
    expect(StartPaymentRequestSchema.safeParse({ testCard: 'stolen' }).success).toBe(false);
  });

  it('VAT rate rows need validTo after validFrom', () => {
    const rate = (validTo: string | null) => ({
      rates: [
        {
          country: 'GB',
          taxCategory: 'standard',
          rateBps: 2100,
          validFrom: '2027-01-01T00:00:00.000Z',
          validTo,
        },
      ],
    });
    expect(UpdateVatRatesRequestSchema.safeParse(rate(null)).success).toBe(true);
    expect(UpdateVatRatesRequestSchema.safeParse(rate('2028-01-01T00:00:00.000Z')).success).toBe(
      true,
    );
    expect(UpdateVatRatesRequestSchema.safeParse(rate('2026-01-01T00:00:00.000Z')).success).toBe(
      false,
    );
  });
});
