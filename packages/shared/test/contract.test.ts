import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ApiErrorSchema,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  type EndpointDefinition,
  OrderListResponseSchema,
  OrderPreviewResponseSchema,
  OrderSchema,
  ProductListResponseSchema,
  RefundResponseSchema,
  StartPaymentResponseSchema,
  CustomerLookupResponseSchema,
  apiError,
  isApiErrorResponse,
  ERROR_CODES_WITH_DETAILS,
  buildPath,
  endpoints,
  exampleCustomerLookup,
  exampleOrder,
  exampleOrderList,
  exampleOrderPreview,
  exampleProductList,
  exampleRefund,
  exampleStartPayment,
  httpStatusForError,
} from '../src/index.js';
import { buildOpenApiDocument } from '../src/openapi.js';

describe('examples satisfy the response schemas', () => {
  it.each([
    ['product list', ProductListResponseSchema, exampleProductList],
    ['customer lookup', CustomerLookupResponseSchema, exampleCustomerLookup],
    ['order preview', OrderPreviewResponseSchema, exampleOrderPreview],
    ['order', OrderSchema, exampleOrder],
    ['order list', OrderListResponseSchema, exampleOrderList],
    ['start payment', StartPaymentResponseSchema, exampleStartPayment],
    ['refund', RefundResponseSchema, exampleRefund],
  ] as const)('%s', (_name, schema, example) => {
    expect(schema.parse(example)).toEqual(example);
  });

  it('example totals are the sums of the example lines', () => {
    const sum = (pick: (l: (typeof exampleOrder.lines)[number]) => number) =>
      exampleOrder.lines.reduce((total, line) => total + pick(line), 0);
    expect(exampleOrder.totals).toEqual({
      subtotalNetMinor: sum((l) => l.lineNetMinor),
      discountTotalMinor: sum((l) => l.discountMinor),
      vatTotalMinor: sum((l) => l.vatMinor),
      totalMinor: sum((l) => l.lineTotalMinor),
    });
    expect(exampleOrderPreview.expectedTotal).toBe(exampleOrderPreview.totals.totalMinor);
  });
});

describe('error bodies', () => {
  it('maps error codes to the HTTP statuses of tab 4, section 12', () => {
    expect(httpStatusForError('VALIDATION_ERROR')).toBe(400);
    expect(httpStatusForError('CUSTOMER_NOT_FOUND')).toBe(404);
    expect(httpStatusForError('ORDER_NOT_FOUND')).toBe(404);
    for (const code of [
      'PRICE_CHANGED',
      'OUT_OF_STOCK',
      'IDEMPOTENCY_KEY_REUSED',
      'ORDER_NOT_PAYABLE',
    ] as const) {
      expect(httpStatusForError(code)).toBe(409);
    }
    expect(httpStatusForError('COUPON_REJECTED')).toBe(422);
    expect(httpStatusForError('PRODUCT_NOT_PURCHASABLE')).toBe(422);
    expect(httpStatusForError('RATE_LIMITED')).toBe(429);
    expect(httpStatusForError('SERVICE_UNAVAILABLE')).toBe(503);
  });

  it('builds and validates bodies with typed details', () => {
    const bodies = [
      apiError(
        'COUPON_REJECTED',
        'Coupon cannot be used',
        { couponCode: 'X', reason: 'EXPIRED' },
        'req-1',
      ),
      apiError('OUT_OF_STOCK', 'Not enough stock', { productIds: ['p1'] }),
      apiError('PRICE_CHANGED', 'Total changed', { preview: exampleOrderPreview }),
      apiError('ORDER_EXPIRED', 'Expired', { orderStatus: 'cancelled', paymentStatus: 'expired' }),
      apiError('VALIDATION_ERROR', 'Invalid', {
        issues: [{ path: ['body', 'lines', 0], message: 'x' }],
      }),
      apiError('CUSTOMER_NOT_FOUND', 'Unknown customer', 'req-2'),
      apiError('INTERNAL_ERROR', 'Oops'),
    ];
    for (const body of bodies) expect(ApiErrorSchema.parse(body)).toEqual(body);
    expect(bodies[0]?.requestId).toBe('req-1');
    expect(bodies[5]?.requestId).toBe('req-2');
  });

  it('is flat: code, message and requestId at the top level, details nested', () => {
    const body = apiError('OUT_OF_STOCK', 'Not enough stock', { productIds: ['p1'] }, 'req-9');
    expect(body).toEqual({
      code: 'OUT_OF_STOCK',
      message: 'Not enough stock',
      requestId: 'req-9',
      details: { productIds: ['p1'] },
    });
    expect(isApiErrorResponse(body)).toBe(true);
    expect(isApiErrorResponse({ error: body })).toBe(false);
    expect(ERROR_CODES_WITH_DETAILS).toContain('PRICE_CHANGED');
    expect(ERROR_CODES_WITH_DETAILS).not.toContain('ORDER_NOT_FOUND');
  });

  it('rejects unknown codes, missing details and details with the wrong shape', () => {
    const parse = (body: unknown) => ApiErrorSchema.safeParse(body).success;
    expect(parse({ code: 'NOPE', message: 'x', requestId: 'r' })).toBe(false);
    expect(parse({ code: 'OUT_OF_STOCK', message: 'x', requestId: 'r' })).toBe(false);
    expect(
      parse({
        code: 'COUPON_REJECTED',
        message: 'x',
        requestId: 'r',
        details: { couponCode: 'X', reason: 'NOPE' },
      }),
    ).toBe(false);
    expect(parse({ code: 'ORDER_NOT_FOUND', message: 'x', requestId: 'r' })).toBe(true);
  });
});

describe('endpoint registry', () => {
  const all = Object.entries(endpoints) as [string, EndpointDefinition][];

  it('has unique operation ids matching the keys and unique method + path pairs', () => {
    for (const [key, def] of all) expect(def.operationId).toBe(key);
    const routes = all.map(([, def]) => `${def.method} ${def.path}`);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it('covers every endpoint of tab 4, section 12', () => {
    const routes = all.map(([, def]) => `${def.method} ${def.path}`).sort();
    expect(routes).toEqual(
      [
        'GET /api/v1/products',
        'GET /api/v1/products/:productId',
        'POST /api/v1/customers/lookup',
        'POST /api/v1/orders/preview',
        'POST /api/v1/orders',
        'GET /api/v1/orders',
        'GET /api/v1/orders/:orderId',
        'POST /api/v1/orders/:orderId/payments',
        'POST /api/v1/orders/:orderId/refund',
        'PUT /api/v1/internal/vat-rates',
        'POST /webhooks/payments',
        'GET /health',
        'GET /ready',
      ].sort(),
    );
  });

  it('never puts the email in a URL: customer endpoints use the body or the header', () => {
    for (const [, def] of all) {
      expect(def.path).not.toMatch(/email/i);
      expect(Object.keys(def.query?.shape ?? {})).not.toContain('email');
    }
    for (const name of ['listOrders', 'getOrder', 'startPayment', 'requestRefund'] as const) {
      expect(Object.keys(endpoints[name].headers.shape)).toContain('x-customer-email');
    }
    for (const name of ['createOrder', 'startPayment', 'requestRefund'] as const) {
      expect(Object.keys(endpoints[name].headers.shape)).toContain('idempotency-key');
    }
  });

  it('lists only known error codes', () => {
    for (const [, def] of all) for (const code of def.errors) expect(ERROR_CODES).toContain(code);
  });

  it('fills path parameters', () => {
    expect(buildPath(endpoints.getOrder.path, { orderId: 'abc' })).toBe('/api/v1/orders/abc');
    expect(buildPath(endpoints.listOrders.path)).toBe('/api/v1/orders');
    expect(() => buildPath(endpoints.getOrder.path)).toThrow(/orderId/);
  });
});

describe('OpenAPI document', () => {
  const doc = buildOpenApiDocument() as {
    openapi: string;
    paths: Record<
      string,
      Record<string, { operationId: string; responses: Record<string, unknown> }>
    >;
    components: { schemas: Record<string, unknown> };
  };

  it('is OpenAPI 3.1 with one operation per registry entry', () => {
    expect(doc.openapi).toBe('3.1.0');
    const operations = Object.values(doc.paths).flatMap((ops) => Object.values(ops));
    expect(operations.map((op) => op.operationId).sort()).toEqual(Object.keys(endpoints).sort());
    expect(doc.paths['/api/v1/orders/{orderId}']?.get?.responses['404']).toBeDefined();
  });

  it('resolves every $ref to a component', () => {
    const refs = JSON.stringify(doc).match(/"\$ref":"[^"]+"/g) ?? [];
    expect(refs.length).toBeGreaterThan(50);
    for (const ref of refs) {
      const name = ref.replace('"$ref":"#/components/schemas/', '').replace(/"$/, '');
      expect(doc.components.schemas, ref).toHaveProperty([name]);
    }
    expect(JSON.stringify(doc)).not.toContain('$defs');
  });

  it('documents every error code in the ErrorCode component', () => {
    expect(doc.components.schemas.ErrorCode).toMatchObject({
      enum: Object.keys(ERROR_HTTP_STATUS),
    });
  });

  it('committed openapi.json is up to date (run `pnpm --filter @fena/shared openapi`)', () => {
    const committed: unknown = JSON.parse(
      readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
    );
    expect(committed).toEqual(JSON.parse(JSON.stringify(doc)));
  });
});
