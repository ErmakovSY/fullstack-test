import { CUSTOMER_EMAIL_HEADER, IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER } from '@fena/shared';
import { ApiError, CLIENT_ERROR_CODES, readErrorBody } from './errors';

export { CUSTOMER_EMAIL_HEADER, IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER };

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  /** Query parameters; null and undefined are left out. */
  query?: Record<string, QueryValue>;
  /** JSON body. */
  body?: unknown;
  /**
   * Send the session's customer email in the X-Customer-Email header (never in the URL).
   * Fails with NO_SESSION, without calling the API, when no customer is selected.
   */
  customer?: boolean;
  /** Idempotency-Key header. Required by create order, start payment and refund. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Overrides the client's default timeout. */
  timeoutMs?: number;
}

export interface ApiClientOptions {
  /** Base URL including /api/v1, without a trailing slash (see config.ts). */
  baseUrl: string;
  /** Reads the customer email from the session store at request time. */
  getCustomerEmail: () => string | null;
  fetch?: typeof fetch;
  /** Default timeout per request; 15 s. */
  timeoutMs?: number;
}

export interface ApiClient {
  readonly baseUrl: string;
  request<T>(method: HttpMethod, path: string, options?: RequestOptions): Promise<T>;
  get<T>(path: string, options?: Omit<RequestOptions, 'body'>): Promise<T>;
  post<T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>): Promise<T>;
}

export function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>) {
  const normalisedPath = path.startsWith('/') ? path : `/${path}`;
  let url = `${baseUrl}${normalisedPath}`;
  if (query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== null && value !== undefined) params.append(key, String(value));
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Thin fetch wrapper for the Orders API.
 *
 * - Every path is relative to the configured base URL (/api/v1).
 * - Customer-scoped calls set `customer: true`; the email comes from the session store.
 * - Create, pay and refund calls pass an `idempotencyKey` (see useIdempotencyKey), so a double
 *   click or a retry reuses the same key.
 * - Any failure becomes an ApiError with a code and a message fit for the customer. A request
 *   aborted by the caller (TanStack Query cancelling a query) rethrows the AbortError untouched.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const defaultTimeoutMs = options.timeoutMs ?? 15_000;

  async function request<T>(
    method: HttpMethod,
    path: string,
    requestOptions: RequestOptions = {},
  ): Promise<T> {
    const headers = new Headers({ Accept: 'application/json' });

    if (requestOptions.customer) {
      const email = options.getCustomerEmail();
      if (!email) throw new ApiError({ status: 0, code: CLIENT_ERROR_CODES.noSession });
      headers.set(CUSTOMER_EMAIL_HEADER, email);
    }
    if (requestOptions.idempotencyKey) {
      headers.set(IDEMPOTENCY_KEY_HEADER, requestOptions.idempotencyKey);
    }
    let body: string | undefined;
    if (requestOptions.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(requestOptions.body);
    }

    // Timeout and caller cancellation share one controller; `timedOut` tells them apart.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, requestOptions.timeoutMs ?? defaultTimeoutMs);
    const callerSignal = requestOptions.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    let response: Response;
    try {
      const init: RequestInit = { method, headers, signal: controller.signal };
      if (body !== undefined) init.body = body;
      response = await doFetch(buildUrl(options.baseUrl, path, requestOptions.query), init);
    } catch (error) {
      if (timedOut)
        throw new ApiError({ status: 0, code: CLIENT_ERROR_CODES.timeout, cause: error });
      if (callerSignal?.aborted) throw error;
      throw new ApiError({ status: 0, code: CLIENT_ERROR_CODES.network, cause: error });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }

    const requestId = response.headers.get(REQUEST_ID_HEADER) ?? undefined;
    let payload: unknown;
    try {
      payload = await readJson(response);
    } catch (error) {
      throw new ApiError({
        status: response.status,
        code: CLIENT_ERROR_CODES.invalidResponse,
        requestId,
        cause: error,
      });
    }

    if (!response.ok) {
      const { body: errorBody, looseCode, looseMessage } = readErrorBody(payload);
      throw new ApiError({
        status: response.status,
        code: errorBody?.code ?? looseCode ?? `HTTP_${response.status}`,
        body: errorBody,
        serverMessage: looseMessage,
        requestId,
      });
    }
    return payload as T;
  }

  return {
    baseUrl: options.baseUrl,
    request,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body }),
  };
}
