import { describe, expect, it, vi } from 'vitest';
import { resolveApiBaseUrl } from '../config';
import { buildUrl, createApiClient, type ApiClientOptions } from './client';
import { ordersApi } from './endpoints';
import { ApiError, isApiError } from './errors';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function setup(
  respond: (url: string, init: RequestInit) => Response | Promise<Response> = () =>
    jsonResponse(200, { ok: true }),
  overrides: Partial<ApiClientOptions> = {},
) {
  let email: string | null = 'Ada@Example.com';
  // The client always calls fetch with a URL string.
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    Promise.resolve(respond(url, init ?? {})),
  );
  const client = createApiClient({
    baseUrl: '/api/v1',
    getCustomerEmail: () => email,
    fetch: fetchMock as unknown as typeof fetch,
    ...overrides,
  });
  const lastCall = () => {
    const call = fetchMock.mock.calls.at(-1);
    if (!call) throw new Error('fetch was not called');
    return { url: call[0], init: call[1] ?? {}, headers: new Headers(call[1]?.headers) };
  };
  return {
    client,
    fetchMock,
    lastCall,
    setEmail: (v: string | null) => {
      email = v;
    },
  };
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

describe('API base URL', () => {
  it('defaults to the same-origin /api/v1 and drops trailing slashes', () => {
    expect(resolveApiBaseUrl(undefined)).toBe('/api/v1');
    expect(resolveApiBaseUrl('  ')).toBe('/api/v1');
    expect(resolveApiBaseUrl('http://localhost:3000/api/v1/')).toBe('http://localhost:3000/api/v1');
  });

  it('builds URLs with encoded query parameters and skips empty values', () => {
    expect(buildUrl('/api/v1', '/products', { currency: 'GBP', deliveryCountry: 'IE' })).toBe(
      '/api/v1/products?currency=GBP&deliveryCountry=IE',
    );
    expect(buildUrl('/api/v1', 'orders', { cursor: null, x: undefined })).toBe('/api/v1/orders');
    expect(buildUrl('/api/v1', '/orders', { cursor: 'a b&c' })).toBe(
      '/api/v1/orders?cursor=a+b%26c',
    );
  });
});

describe('createApiClient', () => {
  it('sends the public catalogue request without the customer email', async () => {
    const { client, lastCall } = setup();
    await ordersApi.listProducts(client, { currency: 'GBP', deliveryCountry: 'GB' });
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/products?currency=GBP&deliveryCountry=GB');
    expect(init.method).toBe('GET');
    expect(headers.has('X-Customer-Email')).toBe(false);
    expect(url).not.toContain('Example.com');
  });

  it('adds X-Customer-Email from the session, unchanged, to customer calls and never to the URL', async () => {
    const { client, lastCall } = setup();
    await ordersApi.listOrders(client, 'cursor-1');
    const { url, headers } = lastCall();
    expect(headers.get('X-Customer-Email')).toBe('Ada@Example.com');
    expect(url).toBe('/api/v1/orders?cursor=cursor-1');
    expect(decodeURIComponent(url)).not.toContain('@');
  });

  it('fails with NO_SESSION, without calling the API, when no customer is selected', async () => {
    const { client, fetchMock, setEmail } = setup();
    setEmail(null);
    const error = await caught(ordersApi.getOrder(client, 'o-1'));
    expect(error.code).toBe('NO_SESSION');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the Idempotency-Key and JSON body for create, pay and refund', async () => {
    const { client, lastCall } = setup(() => jsonResponse(201, { id: 'o-1' }));

    const created = await ordersApi.createOrder(client, { lines: [] }, 'key-create');
    expect(created).toEqual({ id: 'o-1' });
    let call = lastCall();
    expect(call.url).toBe('/api/v1/orders');
    expect(call.init.method).toBe('POST');
    expect(call.headers.get('Idempotency-Key')).toBe('key-create');
    expect(call.headers.get('Content-Type')).toBe('application/json');
    expect(call.headers.get('X-Customer-Email')).toBe('Ada@Example.com');
    expect(call.init.body).toBe(JSON.stringify({ lines: [] }));

    await ordersApi.startPayment(client, 'o/1', 'key-pay');
    call = lastCall();
    expect(call.url).toBe('/api/v1/orders/o%2F1/payments');
    expect(call.headers.get('Idempotency-Key')).toBe('key-pay');

    await ordersApi.requestRefund(client, 'o-1', 'key-refund');
    call = lastCall();
    expect(call.url).toBe('/api/v1/orders/o-1/refund');
    expect(call.headers.get('Idempotency-Key')).toBe('key-refund');
  });

  it('keeps the email in the body, not a header, for customer lookup', async () => {
    const { client, lastCall } = setup();
    await ordersApi.lookupCustomer(client, 'ada@example.com');
    const { init, headers } = lastCall();
    expect(init.body).toBe(JSON.stringify({ email: 'ada@example.com' }));
    expect(headers.has('X-Customer-Email')).toBe(false);
  });

  it('returns undefined for an empty 204 answer', async () => {
    const { client } = setup(() => new Response(null, { status: 204 }));
    await expect(client.post('/x')).resolves.toBeUndefined();
  });
});

describe('error mapping', () => {
  it('maps a known code to a customer message and keeps the details', async () => {
    const body = { code: 'PRICE_CHANGED', message: 'Total changed', newTotal: { amount: 1234 } };
    const { client } = setup(() => jsonResponse(409, body, { 'x-request-id': 'req-9' }));
    const error = await caught(ordersApi.createOrder(client, {}, 'k'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe('PRICE_CHANGED');
    expect(error.userMessage).toMatch(/total changed since you reviewed/i);
    expect(error.body).toEqual(body);
    expect(error.requestId).toBe('req-9');
    expect(error.isClientError).toBe(true);
  });

  it('uses the server message for an unknown 4xx code (business rule reasons)', async () => {
    const { client } = setup(() =>
      jsonResponse(422, { code: 'COUPON_MIN_SPEND', message: 'Spend at least £20 to use it.' }),
    );
    const error = await caught(client.post('/orders/preview', {}));
    expect(error.code).toBe('COUPON_MIN_SPEND');
    expect(error.userMessage).toBe('Spend at least £20 to use it.');
  });

  it('falls back to a message per status when the body is not an error body', async () => {
    const { client } = setup(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await caught(client.get('/orders'));
    expect(error.code).toBe('HTTP_502');
    expect(error.userMessage).toBe('Something went wrong. Please try again.');
    expect(error.isClientError).toBe(false);

    const { client: limited } = setup(() => jsonResponse(429, { error: 'nope' }));
    expect((await caught(limited.get('/products'))).userMessage).toMatch(/too many requests/i);
  });

  it('turns a failed fetch into NETWORK_ERROR', async () => {
    const { client } = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    const error = await caught(client.get('/products'));
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
    expect(error.userMessage).toMatch(/could not reach the server/i);
  });

  it('turns a slow answer into TIMEOUT', async () => {
    const { client } = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
      { timeoutMs: 10 },
    );
    const error = await caught(client.get('/products'));
    expect(error.code).toBe('TIMEOUT');
  });

  it('rethrows a cancellation by the caller untouched', async () => {
    const { client } = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const controller = new AbortController();
    const pending = client.get('/products', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
