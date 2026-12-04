// The API contract as data: one entry per endpoint with its method, path, headers, params, query,
// body, success responses and possible error codes. The API registers its routes from it, the
// OpenAPI document is generated from it, and the web app builds its client and its Mock Service
// Worker handlers from it, so none of them can drift from the schemas.
import type { z } from 'zod';
import {
  ProductListQuerySchema,
  ProductListResponseSchema,
  ProductParamsSchema,
  ProductSchema,
} from './api/catalog.js';
import { CustomerLookupRequestSchema, CustomerLookupResponseSchema } from './api/customers.js';
import {
  CustomerHeadersSchema,
  CustomerIdempotentHeadersSchema,
  IdempotencyHeadersSchema,
  InternalHeadersSchema,
  WebhookHeadersSchema,
} from './api/headers.js';
import {
  HealthResponseSchema,
  ReadinessResponseSchema,
  UpdateVatRatesRequestSchema,
  UpdateVatRatesResponseSchema,
} from './api/internal.js';
import {
  CreateOrderRequestSchema,
  OrderListQuerySchema,
  OrderListResponseSchema,
  OrderParamsSchema,
  OrderPreviewRequestSchema,
  OrderPreviewResponseSchema,
  OrderSchema,
} from './api/orders.js';
import {
  RefundRequestSchema,
  RefundResponseSchema,
  StartPaymentRequestSchema,
  StartPaymentResponseSchema,
} from './api/payments.js';
import { PaymentWebhookEventSchema, WebhookAckSchema } from './api/webhooks.js';
import type { ErrorCode } from './errors.js';
import { API_PREFIX } from './primitives.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT';

export interface EndpointDefinition {
  /** Stable name, also the OpenAPI operationId. */
  operationId: string;
  method: HttpMethod;
  /** Full path with `:param` placeholders (the syntax Fastify and MSW both use). */
  path: string;
  summary: string;
  tag: 'catalog' | 'customers' | 'orders' | 'payments' | 'internal' | 'operations';
  /** True for endpoints the web app calls. */
  usedByWeb: boolean;
  headers?: z.ZodObject;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Success status → response body schema (null = no body). */
  responses: Readonly<Record<number, z.ZodType | null>>;
  /** Error codes this endpoint may return (besides INTERNAL_ERROR, RATE_LIMITED, SERVICE_UNAVAILABLE). */
  errors: readonly ErrorCode[];
}

const v1 = (path: string) => `${API_PREFIX}${path}`;

export const endpoints = {
  listProducts: {
    operationId: 'listProducts',
    method: 'GET',
    path: v1('/products'),
    summary:
      'Catalogue with net price, VAT-inclusive estimate and availability for a currency and delivery country. Public and cacheable.',
    tag: 'catalog',
    usedByWeb: true,
    query: ProductListQuerySchema,
    responses: { 200: ProductListResponseSchema },
    errors: ['VALIDATION_ERROR'],
  },
  getProduct: {
    operationId: 'getProduct',
    method: 'GET',
    path: v1('/products/:productId'),
    summary: 'One product, same shape as a list item.',
    tag: 'catalog',
    usedByWeb: true,
    params: ProductParamsSchema,
    query: ProductListQuerySchema,
    responses: { 200: ProductSchema },
    errors: ['VALIDATION_ERROR', 'PRODUCT_NOT_FOUND'],
  },
  lookupCustomer: {
    operationId: 'lookupCustomer',
    method: 'POST',
    path: v1('/customers/lookup'),
    summary:
      'Checks an email (exact match) and returns the profile, currency, default country and coupons.',
    tag: 'customers',
    usedByWeb: true,
    body: CustomerLookupRequestSchema,
    responses: { 200: CustomerLookupResponseSchema },
    errors: ['VALIDATION_ERROR', 'CUSTOMER_NOT_FOUND'],
  },
  previewOrder: {
    operationId: 'previewOrder',
    method: 'POST',
    path: v1('/orders/preview'),
    summary:
      'Prices a basket without writing anything. A rejected coupon is reported in `coupon`, not as an error.',
    tag: 'orders',
    usedByWeb: true,
    body: OrderPreviewRequestSchema,
    responses: { 200: OrderPreviewResponseSchema },
    errors: ['VALIDATION_ERROR', 'CUSTOMER_NOT_FOUND', 'PRODUCT_NOT_PURCHASABLE'],
  },
  createOrder: {
    operationId: 'createOrder',
    method: 'POST',
    path: v1('/orders'),
    summary:
      'Creates the order, reserves stock and the coupon use. 201 on creation, 200 when the same Idempotency-Key and body are repeated.',
    tag: 'orders',
    usedByWeb: true,
    headers: IdempotencyHeadersSchema,
    body: CreateOrderRequestSchema,
    responses: { 201: OrderSchema, 200: OrderSchema },
    errors: [
      'VALIDATION_ERROR',
      'CUSTOMER_NOT_FOUND',
      'IDEMPOTENCY_KEY_REUSED',
      'PRICE_CHANGED',
      'OUT_OF_STOCK',
      'COUPON_REJECTED',
      'PRODUCT_NOT_PURCHASABLE',
    ],
  },
  listOrders: {
    operationId: 'listOrders',
    method: 'GET',
    path: v1('/orders'),
    summary: "The customer's orders, newest first, cursor-paginated.",
    tag: 'orders',
    usedByWeb: true,
    headers: CustomerHeadersSchema,
    query: OrderListQuerySchema,
    responses: { 200: OrderListResponseSchema },
    errors: ['VALIDATION_ERROR', 'CUSTOMER_NOT_FOUND'],
  },
  getOrder: {
    operationId: 'getOrder',
    method: 'GET',
    path: v1('/orders/:orderId'),
    summary:
      "Order detail with lines, statuses, last payment attempt, refund and available actions. An overdue order is expired before it is returned. 404 for another customer's order.",
    tag: 'orders',
    usedByWeb: true,
    headers: CustomerHeadersSchema,
    params: OrderParamsSchema,
    responses: { 200: OrderSchema },
    errors: ['VALIDATION_ERROR', 'ORDER_NOT_FOUND'],
  },
  startPayment: {
    operationId: 'startPayment',
    method: 'POST',
    path: v1('/orders/:orderId/payments'),
    summary:
      'Starts the hosted checkout, or returns the open one (resumed = true). 201 when a new attempt is created, 200 otherwise.',
    tag: 'payments',
    usedByWeb: true,
    headers: CustomerIdempotentHeadersSchema,
    params: OrderParamsSchema,
    body: StartPaymentRequestSchema,
    responses: { 201: StartPaymentResponseSchema, 200: StartPaymentResponseSchema },
    errors: [
      'VALIDATION_ERROR',
      'ORDER_NOT_FOUND',
      'IDEMPOTENCY_KEY_REUSED',
      'ORDER_NOT_PAYABLE',
      'ORDER_EXPIRED',
      'PAYMENT_PROVIDER_ERROR',
    ],
  },
  requestRefund: {
    operationId: 'requestRefund',
    method: 'POST',
    path: v1('/orders/:orderId/refund'),
    summary:
      'Requests a full refund of a paid order. 202 with the pending refund; a repeated request returns the same refund.',
    tag: 'payments',
    usedByWeb: true,
    headers: CustomerIdempotentHeadersSchema,
    params: OrderParamsSchema,
    body: RefundRequestSchema,
    responses: { 202: RefundResponseSchema },
    errors: ['VALIDATION_ERROR', 'ORDER_NOT_FOUND', 'IDEMPOTENCY_KEY_REUSED', 'REFUND_NOT_ALLOWED'],
  },
  updateVatRates: {
    operationId: 'updateVatRates',
    method: 'PUT',
    path: v1('/internal/vat-rates'),
    summary:
      'Upserts VAT rate rows and clears the VAT cache, so the change is live without a restart.',
    tag: 'internal',
    usedByWeb: false,
    headers: InternalHeadersSchema,
    body: UpdateVatRatesRequestSchema,
    responses: { 200: UpdateVatRatesResponseSchema },
    errors: ['VALIDATION_ERROR', 'UNAUTHORIZED'],
  },
  paymentWebhook: {
    operationId: 'paymentWebhook',
    method: 'POST',
    path: '/webhooks/payments',
    summary:
      'Payment provider events. Signature-verified; 200 only after the event is applied and committed.',
    tag: 'operations',
    usedByWeb: false,
    headers: WebhookHeadersSchema,
    body: PaymentWebhookEventSchema,
    responses: { 200: WebhookAckSchema },
    errors: ['VALIDATION_ERROR', 'INVALID_SIGNATURE'],
  },
  health: {
    operationId: 'health',
    method: 'GET',
    path: '/health',
    summary: 'Liveness: the process is up.',
    tag: 'operations',
    usedByWeb: false,
    responses: { 200: HealthResponseSchema },
    errors: [],
  },
  ready: {
    operationId: 'ready',
    method: 'GET',
    path: '/ready',
    summary: 'Readiness: database and both Redis instances reachable (503 otherwise).',
    tag: 'operations',
    usedByWeb: false,
    responses: { 200: ReadinessResponseSchema, 503: ReadinessResponseSchema },
    errors: [],
  },
} as const satisfies Record<string, EndpointDefinition>;

export type Endpoints = typeof endpoints;
export type EndpointName = keyof Endpoints;

type Field<N extends EndpointName, K extends string> =
  Endpoints[N] extends Record<K, infer S> ? (S extends z.ZodType ? S : never) : never;

/** Body the client sends (input type, before defaults and coercion). */
export type EndpointBody<N extends EndpointName> = z.input<Field<N, 'body'>>;
export type EndpointQuery<N extends EndpointName> = z.input<Field<N, 'query'>>;
export type EndpointParams<N extends EndpointName> = z.output<Field<N, 'params'>>;
export type EndpointHeaders<N extends EndpointName> = z.input<Field<N, 'headers'>>;

/** Union of the success response bodies of an endpoint. */
export type EndpointResponse<N extends EndpointName> = {
  [S in keyof Endpoints[N]['responses']]: Endpoints[N]['responses'][S] extends z.ZodType
    ? z.output<Endpoints[N]['responses'][S]>
    : never;
}[keyof Endpoints[N]['responses']];

/** Fills `:param` placeholders: buildPath(endpoints.getOrder.path, { orderId }). */
export function buildPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter "${name}" for ${path}`);
    return encodeURIComponent(value);
  });
}
