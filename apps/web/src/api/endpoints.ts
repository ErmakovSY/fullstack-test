import { type ApiClient } from './client';

/**
 * Orders API routes (tab 4, section 12), relative to /api/v1.
 *
 * Request and response types are deliberately generic here: the real Zod schemas and types are
 * published by @fena/shared at gate B, and these functions get typed (and responses parsed) then.
 * What is fixed already is which call carries which header:
 *   - X-Customer-Email: every order route.
 *   - Idempotency-Key: create order, start payment, refund.
 *   - Neither: the public catalogue; customer lookup and preview send the email in the body.
 */
export const paths = {
  products: '/products',
  customerLookup: '/customers/lookup',
  orderPreview: '/orders/preview',
  orders: '/orders',
  order: (orderId: string) => `/orders/${encodeURIComponent(orderId)}`,
  orderPayments: (orderId: string) => `/orders/${encodeURIComponent(orderId)}/payments`,
  orderRefund: (orderId: string) => `/orders/${encodeURIComponent(orderId)}/refund`,
} as const;

interface Signal {
  signal?: AbortSignal;
}

export const ordersApi = {
  listProducts: <T = unknown>(
    client: ApiClient,
    query: { currency: string; deliveryCountry: string },
    opts: Signal = {},
  ) => client.get<T>(paths.products, { ...opts, query }),

  lookupCustomer: <T = unknown>(client: ApiClient, email: string, opts: Signal = {}) =>
    client.post<T>(paths.customerLookup, { email }, opts),

  previewOrder: <T = unknown>(client: ApiClient, body: unknown, opts: Signal = {}) =>
    client.post<T>(paths.orderPreview, body, opts),

  createOrder: <T = unknown>(client: ApiClient, body: unknown, idempotencyKey: string) =>
    client.post<T>(paths.orders, body, { customer: true, idempotencyKey }),

  listOrders: <T = unknown>(client: ApiClient, cursor?: string | null, opts: Signal = {}) =>
    client.get<T>(paths.orders, { ...opts, customer: true, query: { cursor } }),

  getOrder: <T = unknown>(client: ApiClient, orderId: string, opts: Signal = {}) =>
    client.get<T>(paths.order(orderId), { ...opts, customer: true }),

  startPayment: <T = unknown>(
    client: ApiClient,
    orderId: string,
    idempotencyKey: string,
    body: unknown = {},
  ) => client.post<T>(paths.orderPayments(orderId), body, { customer: true, idempotencyKey }),

  requestRefund: <T = unknown>(client: ApiClient, orderId: string, idempotencyKey: string) =>
    client.post<T>(paths.orderRefund(orderId), {}, { customer: true, idempotencyKey }),
};
