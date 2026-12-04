/**
 * Mock Service Worker handlers built from the @fena/shared endpoint registry: method and path come
 * from `endpoints`, every request is validated with the endpoint's header, param, query and body
 * schemas (400 VALIDATION_ERROR like the API), and every response is parsed with the endpoint's
 * response schema, so a mock that drifts from the contract fails loudly instead of passing tests.
 */
import {
  apiError,
  type ApiError as ApiErrorBody,
  type CreateOrderRequest,
  type CustomerLookupRequest,
  type EndpointDefinition,
  type EndpointName,
  endpoints,
  ERROR_HTTP_STATUS,
  type OrderListQuery,
  type OrderPreviewRequest,
  type ProductListQuery,
  REQUEST_ID_HEADER,
  type StartPaymentRequest,
} from '@fena/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import { MockApiError, mockDb } from './db';

interface SafeParser {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: unknown }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

interface ParsedRequest {
  headers: Record<string, string>;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
}

interface MockResult {
  status: number;
  body: unknown;
}

let requestCounter = 0;
const nextRequestId = () => `mock-${(++requestCounter).toString(36)}`;

function errorResponse(body: ApiErrorBody, requestId: string) {
  return HttpResponse.json(body, {
    status: ERROR_HTTP_STATUS[body.code],
    headers: { [REQUEST_ID_HEADER]: requestId },
  });
}

function validate(
  part: 'headers' | 'params' | 'query' | 'body',
  schema: unknown,
  value: unknown,
  issues: { path: (string | number)[]; message: string }[],
): unknown {
  if (!schema) return value;
  const result = (schema as SafeParser).safeParse(value);
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    issues.push({
      path: [part, ...issue.path.map((p) => (typeof p === 'number' ? p : String(p)))],
      message: issue.message,
    });
  }
  return undefined;
}

/** One handler for a registry endpoint; `resolve` gets the validated request. */
function route(name: EndpointName, resolve: (request: ParsedRequest) => MockResult): HttpHandler {
  const endpoint: EndpointDefinition = endpoints[name];
  const method = endpoint.method.toLowerCase() as 'get' | 'post' | 'put';
  // Any origin: works with the same-origin /api/v1 and with an absolute VITE_API_URL.
  return http[method](`*${endpoint.path}`, async ({ request, params }) => {
    const requestId = nextRequestId();
    const issues: { path: (string | number)[]; message: string }[] = [];

    let rawBody: unknown;
    if (endpoint.body) {
      try {
        rawBody = await request.json();
      } catch {
        issues.push({ path: ['body'], message: 'Body must be JSON' });
      }
    }
    const parsed: ParsedRequest = {
      headers: validate(
        'headers',
        endpoint.headers,
        Object.fromEntries(request.headers),
        issues,
      ) as Record<string, string>,
      params: validate('params', endpoint.params, params, issues) as Record<string, string>,
      query: validate(
        'query',
        endpoint.query,
        Object.fromEntries(new URL(request.url).searchParams),
        issues,
      ) as Record<string, string>,
      body: issues.length ? undefined : validate('body', endpoint.body, rawBody, issues),
    };
    if (issues.length > 0) {
      return errorResponse(
        apiError('VALIDATION_ERROR', 'Request validation failed', { issues }, requestId),
        requestId,
      );
    }

    let result: MockResult;
    try {
      result = resolve(parsed);
      mockDb.save();
    } catch (error) {
      mockDb.save();
      if (error instanceof MockApiError) {
        const body = (
          error.details === undefined
            ? { code: error.code, message: error.message, requestId }
            : { code: error.code, message: error.message, requestId, details: error.details }
        ) as ApiErrorBody;
        return errorResponse(body, requestId);
      }
      throw error;
    }

    const schema = endpoint.responses[result.status] as SafeParser | null | undefined;
    const checked = schema?.safeParse(result.body);
    if (!checked?.success) {
      // The mock no longer matches the contract: fail the request (and the test) loudly.
      console.error(`[mocks] ${name} ${result.status} does not match the contract`, checked);
      return errorResponse(
        apiError('INTERNAL_ERROR', `Mock for ${name} does not match the contract`, requestId),
        requestId,
      );
    }
    return HttpResponse.json(checked.data as Record<string, unknown>, {
      status: result.status,
      headers: { [REQUEST_ID_HEADER]: requestId },
    });
  });
}

const ok = (body: unknown, status = 200): MockResult => ({ status, body });

export const handlers: HttpHandler[] = [
  route('listProducts', ({ query }) => {
    const q = query as unknown as ProductListQuery;
    return ok(mockDb.listProducts(q.currency, q.deliveryCountry));
  }),
  route('getProduct', ({ params, query }) => {
    const q = query as unknown as ProductListQuery;
    return ok(mockDb.getProduct(params.productId ?? '', q.currency, q.deliveryCountry));
  }),
  route('lookupCustomer', ({ body }) =>
    ok(mockDb.lookupCustomer((body as CustomerLookupRequest).email)),
  ),
  route('previewOrder', ({ body }) => {
    const request = body as OrderPreviewRequest;
    return ok(mockDb.preview(request.email, request));
  }),
  route('createOrder', ({ body, headers }) =>
    mockDb.createOrder(body as CreateOrderRequest, headers['idempotency-key'] ?? ''),
  ),
  route('listOrders', ({ headers, query }) => {
    const q = query as unknown as OrderListQuery;
    return ok(mockDb.listOrders(headers['x-customer-email'] ?? '', q.cursor, q.limit));
  }),
  route('getOrder', ({ headers, params }) =>
    ok(mockDb.getOrder(headers['x-customer-email'] ?? '', params.orderId ?? '')),
  ),
  route('startPayment', ({ headers, params, body }) =>
    mockDb.startPayment(
      headers['x-customer-email'] ?? '',
      params.orderId ?? '',
      (body as StartPaymentRequest).testCard,
      headers['idempotency-key'] ?? '',
    ),
  ),
  route('requestRefund', ({ headers, params }) =>
    mockDb.requestRefund(
      headers['x-customer-email'] ?? '',
      params.orderId ?? '',
      headers['idempotency-key'] ?? '',
    ),
  ),
];

/** Answers one endpoint with a contract error (for tests of error states). */
export function errorHandler(name: EndpointName, body: ApiErrorBody): HttpHandler {
  const endpoint: EndpointDefinition = endpoints[name];
  const method = endpoint.method.toLowerCase() as 'get' | 'post' | 'put';
  return http[method](`*${endpoint.path}`, () => errorResponse(body, body.requestId));
}
