// PaymentProvider port and its HTTP adapter (payment-sim today, a real provider later: only the
// base URL and key change). Every call has a 5 s timeout; only idempotent calls (GET, or POST with
// an Idempotency-Key) are retried, always with the same key; errors are classified so callers can
// tell "try again" from "record and stop".

export type ProviderErrorKind = 'transient' | 'permanent';

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export type ProviderIntentStatus =
  'requires_payment_method' | 'processing' | 'succeeded' | 'failed' | 'canceled';

export interface ProviderIntent {
  id: string;
  status: ProviderIntentStatus;
  amount: number;
  currency: string;
  checkoutUrl: string;
  expiresAt: Date;
  metadata: Record<string, string>;
  lastPaymentError: { code: string; message: string } | null;
}

export interface ProviderRefund {
  id: string;
  paymentIntentId: string;
  status: 'pending' | 'succeeded' | 'failed';
  amount: number;
  failureReason: string | null;
}

export interface CreateIntentInput {
  amount: number;
  currency: string;
  expiresAt: Date;
  metadata: Record<string, string>;
  returnUrl: string | null;
  idempotencyKey: string;
}

export interface PaymentProvider {
  createIntent(input: CreateIntentInput): Promise<ProviderIntent>;
  getIntent(id: string): Promise<ProviderIntent>;
  cancelIntent(id: string, idempotencyKey: string): Promise<ProviderIntent>;
  createRefund(input: {
    paymentIntentId: string;
    amount: number;
    idempotencyKey: string;
  }): Promise<ProviderRefund>;
  getRefund(id: string): Promise<ProviderRefund>;
}

export interface HttpProviderOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
}

/** Transient: network errors, timeouts, 429 and 5xx. Everything else is permanent. */
export function classifyStatus(status: number): ProviderErrorKind {
  return status === 429 || status >= 500 ? 'transient' : 'permanent';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface RawIntent {
  id: string;
  status: ProviderIntentStatus;
  amount: number;
  currency: string;
  checkout_url: string;
  expires_at: number;
  metadata: Record<string, string> | null;
  last_payment_error: { code: string; message: string } | null;
}

interface RawRefund {
  id: string;
  payment_intent: string;
  status: ProviderRefund['status'];
  amount: number;
  failure_reason: string | null;
}

function toIntent(raw: RawIntent): ProviderIntent {
  return {
    id: raw.id,
    status: raw.status,
    amount: raw.amount,
    currency: raw.currency,
    checkoutUrl: raw.checkout_url,
    expiresAt: new Date(raw.expires_at * 1000),
    metadata: raw.metadata ?? {},
    lastPaymentError: raw.last_payment_error ?? null,
  };
}

function toRefund(raw: RawRefund): ProviderRefund {
  return {
    id: raw.id,
    paymentIntentId: raw.payment_intent,
    status: raw.status,
    amount: raw.amount,
    failureReason: raw.failure_reason ?? null,
  };
}

export class HttpPaymentProvider implements PaymentProvider {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;

  constructor(private readonly options: HttpProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.retryBaseMs = options.retryBaseMs ?? 200;
  }

  async createIntent(input: CreateIntentInput): Promise<ProviderIntent> {
    const raw = await this.request<RawIntent>('POST', '/v1/payment_intents', {
      body: {
        amount: input.amount,
        currency: input.currency.toLowerCase(),
        expires_at: Math.floor(input.expiresAt.getTime() / 1000),
        metadata: input.metadata,
        return_url: input.returnUrl,
      },
      idempotencyKey: input.idempotencyKey,
    });
    return toIntent(raw);
  }

  async getIntent(id: string): Promise<ProviderIntent> {
    return toIntent(
      await this.request<RawIntent>('GET', `/v1/payment_intents/${encodeURIComponent(id)}`),
    );
  }

  async cancelIntent(id: string, idempotencyKey: string): Promise<ProviderIntent> {
    return toIntent(
      await this.request<RawIntent>(
        'POST',
        `/v1/payment_intents/${encodeURIComponent(id)}/cancel`,
        {
          idempotencyKey,
        },
      ),
    );
  }

  async createRefund(input: {
    paymentIntentId: string;
    amount: number;
    idempotencyKey: string;
  }): Promise<ProviderRefund> {
    return toRefund(
      await this.request<RawRefund>('POST', '/v1/refunds', {
        body: { payment_intent: input.paymentIntentId, amount: input.amount },
        idempotencyKey: input.idempotencyKey,
      }),
    );
  }

  async getRefund(id: string): Promise<ProviderRefund> {
    return toRefund(await this.request<RawRefund>('GET', `/v1/refunds/${encodeURIComponent(id)}`));
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; idempotencyKey?: string } = {},
  ): Promise<T> {
    const retryable = method === 'GET' || options.idempotencyKey !== undefined;
    const attempts = retryable ? this.maxAttempts : 1;
    let lastError: ProviderError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.once<T>(method, path, options);
      } catch (error) {
        lastError =
          error instanceof ProviderError
            ? error
            : new ProviderError(
                'transient',
                error instanceof Error ? error.message : String(error),
              );
        if (lastError.kind === 'permanent' || attempt === attempts) throw lastError;
        await sleep(lastError.retryAfterMs ?? this.retryBaseMs * 2 ** (attempt - 1));
      }
    }
    throw lastError ?? new ProviderError('transient', 'request failed');
  }

  private async once<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; idempotencyKey?: string },
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new ProviderError(
        'transient',
        timedOut
          ? `payment provider timed out after ${this.timeoutMs} ms`
          : `payment provider unreachable: ${String(error)}`,
      );
    }
    const text = await response.text();
    const body = text ? (JSON.parse(text) as unknown) : null;
    if (response.ok) return body as T;
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new ProviderError(
      classifyStatus(response.status),
      error?.message ?? `payment provider answered ${response.status}`,
      response.status,
      error?.code,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
    );
  }
}
