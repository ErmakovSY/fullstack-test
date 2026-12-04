import { describe, expect, it, vi } from 'vitest';
import { resolveApiBaseUrl } from '../config';
import { buildUrl, createApiClient, type ApiClientOptions } from './client';
import {
  apiError,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  exampleCustomerLookup,
  exampleOrder,
  exampleOrderList,
  exampleOrderPreview,
  exampleProductList,
  exampleRefund,
  exampleStartPayment,
} from '@fena/shared';
import { ApiError, isApiError, messageFor } from './errors';
import { ordersApi } from './ordersApi';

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
  let responder = respond;
  // The client always calls fetch with a URL string.
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    Promise.resolve(responder(url, init ?? {})),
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
    setResponse: (next: typeof respond) => {
      responder = next;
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

describe('createApiClient with the typed endpoints', () => {
  it('sends the public catalogue request without the customer email', async () => {
    const { client, lastCall } = setup(() => jsonResponse(200, exampleProductList));
    const list = await ordersApi.listProducts(client, { currency: 'GBP', deliveryCountry: 'GB' });
    expect(list.items).toHaveLength(exampleProductList.items.length);
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/products?currency=GBP&deliveryCountry=GB');
    expect(init.method).toBe('GET');
    expect(headers.has('X-Customer-Email')).toBe(false);
    expect(url).not.toContain('Example.com');
  });

  it('adds X-Customer-Email from the session, unchanged, to customer calls and never to the URL', async () => {
    const { client, lastCall } = setup(() => jsonResponse(200, exampleOrderList));
    await ordersApi.listOrders(client, { cursor: 'cursor-1', limit: 10 });
    const { url, headers } = lastCall();
    expect(headers.get('X-Customer-Email')).toBe('Ada@Example.com');
    expect(url).toBe('/api/v1/orders?cursor=cursor-1&limit=10');
    expect(decodeURIComponent(url)).not.toContain('@');
  });

  it('fails with NO_SESSION, without calling the API, when no customer is selected', async () => {
    const { client, fetchMock, setEmail } = setup();
    setEmail(null);
    const error = await caught(ordersApi.getOrder(client, exampleOrder.id));
    expect(error.code).toBe('NO_SESSION');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the Idempotency-Key and JSON body for create, pay and refund', async () => {
    const { client, lastCall, setResponse } = setup(() => jsonResponse(201, exampleOrder));
    const body = {
      email: 'Ada@Example.com',
      lines: [{ productId: 'prod-desk', quantity: 1 }],
      expectedTotal: 12_000,
    };
    const created = await ordersApi.createOrder(client, body, 'key-create');
    expect(created.id).toBe(exampleOrder.id);
    let call = lastCall();
    expect(call.url).toBe('/api/v1/orders');
    expect(call.init.method).toBe('POST');
    expect(call.headers.get('Idempotency-Key')).toBe('key-create');
    expect(call.headers.get('Content-Type')).toBe('application/json');
    // The contract carries the email in the create body, not in a header.
    expect(call.headers.has('X-Customer-Email')).toBe(false);
    expect(call.init.body).toBe(JSON.stringify(body));

    setResponse(() => jsonResponse(201, exampleStartPayment));
    await ordersApi.startPayment(client, 'o/1', { testCard: 'declined' }, 'key-pay');
    call = lastCall();
    expect(call.url).toBe('/api/v1/orders/o%2F1/payments');
    expect(call.headers.get('Idempotency-Key')).toBe('key-pay');
    expect(call.headers.get('X-Customer-Email')).toBe('Ada@Example.com');
    expect(call.init.body).toBe(JSON.stringify({ testCard: 'declined' }));

    setResponse(() => jsonResponse(202, exampleRefund));
    await ordersApi.requestRefund(client, 'o-1', 'key-refund');
    call = lastCall();
    expect(call.url).toBe('/api/v1/orders/o-1/refund');
    expect(call.headers.get('Idempotency-Key')).toBe('key-refund');
  });

  it('keeps the email in the body, not a header, for customer lookup', async () => {
    const { client, lastCall } = setup(() => jsonResponse(200, exampleCustomerLookup));
    await ordersApi.lookupCustomer(client, { email: 'ada@example.com' });
    const { init, headers } = lastCall();
    expect(init.body).toBe(JSON.stringify({ email: 'ada@example.com' }));
    expect(headers.has('X-Customer-Email')).toBe(false);
  });

  it('rejects a success body that does not match the contract with INVALID_RESPONSE', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client } = setup(() => jsonResponse(200, { items: 'nope' }));
    const error = await caught(
      ordersApi.listProducts(client, { currency: 'GBP', deliveryCountry: 'GB' }),
    );
    expect(error.code).toBe('INVALID_RESPONSE');
  });

  it('returns undefined for an empty 204 answer', async () => {
    const { client } = setup(() => new Response(null, { status: 204 }));
    await expect(client.post('/x')).resolves.toBeUndefined();
  });
});

describe('error mapping', () => {
  it('maps a contract error to a customer message and exposes typed details', async () => {
    const body = apiError(
      'PRICE_CHANGED',
      'Total changed',
      { preview: exampleOrderPreview },
      'req-9',
    );
    const { client } = setup(() => jsonResponse(409, body, { 'X-Request-Id': 'req-9' }));
    const error = await caught(
      ordersApi.createOrder(
        client,
        { email: 'a@b.co', lines: [{ productId: 'p', quantity: 1 }], expectedTotal: 1 },
        'key-12345',
      ),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe('PRICE_CHANGED');
    expect(error.userMessage).toMatch(/total changed since you reviewed/i);
    expect(error.detailsFor('PRICE_CHANGED')?.preview.expectedTotal).toBe(
      exampleOrderPreview.expectedTotal,
    );
    expect(error.detailsFor('OUT_OF_STOCK')).toBeUndefined();
    expect(error.requestId).toBe('req-9');
    expect(error.isClientError).toBe(true);
  });

  it('explains a rejected coupon with its reason code', async () => {
    const body = apiError('COUPON_REJECTED', 'Coupon rejected', {
      couponCode: 'X',
      reason: 'MIN_SUBTOTAL_NOT_MET',
    });
    const { client } = setup(() => jsonResponse(422, body));
    const error = await caught(client.post('/orders', {}));
    expect(error.userMessage).toMatch(/minimum spend/i);
  });

  it('has a message for every contract error code', () => {
    for (const code of ERROR_CODES) {
      const message = messageFor(ERROR_HTTP_STATUS[code], code);
      expect(message, code).not.toBe('Something went wrong. Please try again.');
    }
  });

  it('uses the server message for an unknown 4xx code outside the contract', async () => {
    const { client } = setup(() =>
      jsonResponse(418, { code: 'TEAPOT', message: 'I am a teapot.' }),
    );
    const error = await caught(client.post('/orders/preview', {}));
    expect(error.code).toBe('TEAPOT');
    expect(error.body).toBeUndefined();
    expect(error.userMessage).toBe('I am a teapot.');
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
