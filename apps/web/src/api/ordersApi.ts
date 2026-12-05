/**
 * Typed calls for every endpoint the web app uses, built from the `endpoints` registry in
 * @fena/shared: paths, request types and response schemas come from the contract. Every success
 * response is parsed with its schema, so a contract drift surfaces as INVALID_RESPONSE instead of
 * a broken screen. Lookup and preview use the lenient schemas in ./contract, which accept coupon
 * reason codes newer than this bundle.
 *
 * Headers per the contract:
 *   - X-Customer-Email: list orders, order detail, start payment, refund.
 *   - Idempotency-Key: create order, start payment, refund.
 *   - Catalogue, customer lookup, preview and create carry no customer header (email in the body
 *     for the last three).
 */
import {
  API_PREFIX,
  buildPath,
  type CreateOrderRequest,
  type CustomerLookupRequest,
  type EndpointName,
  endpoints,
  type OrderPreviewRequest,
  type ProductListQuery,
  type StartPaymentRequest,
} from '@fena/shared';
import { type ApiClient, type RequestOptions } from './client';
import { CLIENT_RESPONSE_SCHEMAS, type ClientResponse } from './contract';
import { ApiError, CLIENT_ERROR_CODES } from './errors';

interface SafeParser {
  safeParse(value: unknown): { success: true; data: unknown } | { success: false; error: unknown };
}

/** Registry paths include /api/v1; the client's base URL does too. */
export function relativePath(name: EndpointName, params: Record<string, string> = {}): string {
  const full = buildPath(endpoints[name].path, params);
  return full.startsWith(API_PREFIX) ? full.slice(API_PREFIX.length) : full;
}

function responseSchemas(name: EndpointName): (SafeParser | null)[] {
  if (Object.hasOwn(CLIENT_RESPONSE_SCHEMAS, name)) {
    return [CLIENT_RESPONSE_SCHEMAS[name as keyof typeof CLIENT_RESPONSE_SCHEMAS]];
  }
  return Object.values(endpoints[name].responses as Record<number, SafeParser | null>);
}

/** Validates a success body against the endpoint's response schemas. */
export function parseResponse<N extends EndpointName>(
  name: N,
  payload: unknown,
): ClientResponse<N> {
  let lastError: unknown;
  for (const schema of responseSchemas(name)) {
    if (!schema) continue;
    const result = schema.safeParse(payload);
    if (result.success) return result.data as ClientResponse<N>;
    lastError = result.error;
  }
  console.error(`[api] ${name}: response does not match the contract`, lastError);
  throw new ApiError({ status: 0, code: CLIENT_ERROR_CODES.invalidResponse, cause: lastError });
}

function opts(signal: AbortSignal | undefined, extra: Omit<RequestOptions, 'signal'> = {}) {
  return signal ? { ...extra, signal } : extra;
}

async function call<N extends EndpointName>(
  client: ApiClient,
  name: N,
  path: string,
  options: RequestOptions,
): Promise<ClientResponse<N>> {
  const payload = await client.request<unknown>(endpoints[name].method, path, options);
  return parseResponse(name, payload);
}

export const ordersApi = {
  listProducts: (client: ApiClient, query: ProductListQuery, signal?: AbortSignal) =>
    call(client, 'listProducts', relativePath('listProducts'), opts(signal, { query })),

  lookupCustomer: (client: ApiClient, body: CustomerLookupRequest, signal?: AbortSignal) =>
    call(client, 'lookupCustomer', relativePath('lookupCustomer'), opts(signal, { body })),

  previewOrder: (client: ApiClient, body: OrderPreviewRequest, signal?: AbortSignal) =>
    call(client, 'previewOrder', relativePath('previewOrder'), opts(signal, { body })),

  createOrder: (client: ApiClient, body: CreateOrderRequest, idempotencyKey: string) =>
    call(client, 'createOrder', relativePath('createOrder'), { body, idempotencyKey }),

  listOrders: (
    client: ApiClient,
    query: { cursor?: string | null; limit?: number },
    signal?: AbortSignal,
  ) =>
    call(
      client,
      'listOrders',
      relativePath('listOrders'),
      opts(signal, { customer: true, query: { cursor: query.cursor, limit: query.limit } }),
    ),

  getOrder: (client: ApiClient, orderId: string, signal?: AbortSignal) =>
    call(
      client,
      'getOrder',
      relativePath('getOrder', { orderId }),
      opts(signal, { customer: true }),
    ),

  startPayment: (
    client: ApiClient,
    orderId: string,
    body: StartPaymentRequest,
    idempotencyKey: string,
  ) =>
    call(client, 'startPayment', relativePath('startPayment', { orderId }), {
      body,
      customer: true,
      idempotencyKey,
    }),

  requestRefund: (client: ApiClient, orderId: string, idempotencyKey: string) =>
    call(client, 'requestRefund', relativePath('requestRefund', { orderId }), {
      body: {},
      customer: true,
      idempotencyKey,
    }),
};
