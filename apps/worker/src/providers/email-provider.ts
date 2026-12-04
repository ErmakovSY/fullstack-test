// EmailProvider port and its HTTP adapter (email-sim today, a real vendor later). The adapter
// does not retry by itself: the email job does, with backoff. It only classifies failures:
// 429 (with Retry-After), 5xx, timeouts and network errors are transient; other 4xx, such as a
// hard bounce, are permanent and must not be retried.

export class EmailProviderError extends Error {
  override readonly name = 'EmailProviderError';
  constructor(
    readonly kind: 'transient' | 'permanent',
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface SendEmailInput {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** The notification id: a retry after a crash returns the first message instead of a second. */
  idempotencyKey: string;
}

export interface EmailProvider {
  send(input: SendEmailInput): Promise<{ messageId: string }>;
}

export class HttpEmailProvider implements EmailProvider {
  private readonly baseUrl: string;

  constructor(private readonly options: { baseUrl: string; apiKey: string; timeoutMs?: number }) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
  }

  async send(input: SendEmailInput): Promise<{ messageId: string }> {
    const timeoutMs = this.options.timeoutMs ?? 5_000;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': input.idempotencyKey,
        },
        body: JSON.stringify({
          from: input.from,
          to: input.to,
          subject: input.subject,
          html: input.html,
          ...(input.text ? { text: input.text } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new EmailProviderError(
        'transient',
        `email provider unreachable or timed out: ${String(error)}`,
      );
    }
    const body = (await response.json().catch(() => null)) as {
      id?: string;
      error?: { code?: string; message?: string };
    } | null;
    if (response.ok && body?.id) return { messageId: body.id };
    const transient = response.status === 429 || response.status >= 500;
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new EmailProviderError(
      transient ? 'transient' : 'permanent',
      body?.error?.message ?? `email provider answered ${response.status}`,
      response.status,
      body?.error?.code,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
    );
  }
}
