/**
 * API errors and the messages shown to the customer.
 *
 * Every API error body carries a machine-readable `code` (tab 4, section 12), for example
 * `{ "code": "PRICE_CHANGED", "message": "...", ...details }`. The client turns any failed call
 * into an ApiError; screens show `error.userMessage` and branch on `error.code`.
 *
 * The code table below is provisional: the authoritative list of error and reason codes comes
 * from @fena/shared at gate B, and this table is aligned with it then.
 */

/** Codes produced by the client itself (no response from the API). */
export const CLIENT_ERROR_CODES = {
  network: 'NETWORK_ERROR',
  timeout: 'TIMEOUT',
  noSession: 'NO_SESSION',
  invalidResponse: 'INVALID_RESPONSE',
  unknown: 'UNKNOWN_ERROR',
} as const;

/** Shape of an API error body. Extra fields (reason codes, new totals, ...) are kept as-is. */
export interface ApiErrorBody {
  code: string;
  message?: string;
  [key: string]: unknown;
}

const CODE_MESSAGES: Record<string, string> = {
  // Client-side
  NETWORK_ERROR: 'We could not reach the server. Check your connection and try again.',
  TIMEOUT: 'The server took too long to answer. Please try again.',
  NO_SESSION: 'Please enter your email address first.',
  INVALID_RESPONSE: 'The server sent an unexpected answer. Please try again.',
  // API (provisional names, aligned with @fena/shared at gate B)
  VALIDATION_ERROR: 'Some details are not valid. Please check them and try again.',
  CUSTOMER_NOT_FOUND:
    'We could not find a customer with that email. It must match exactly, including capital letters.',
  ORDER_NOT_FOUND: 'This order does not exist, or it belongs to another customer.',
  PRICE_CHANGED:
    'The total changed since you reviewed your order. Please check the new figures before placing it.',
  OUT_OF_STOCK: 'One or more items are no longer available in the quantity you chose.',
  IDEMPOTENCY_KEY_REUSED:
    'This request clashes with an earlier one. Please refresh the page and try again.',
  ORDER_EXPIRED: 'This order has expired and can no longer be paid. Please place a new order.',
  INVALID_ORDER_STATE:
    'This action is no longer available for this order. Refresh to see its status.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  SERVICE_UNAVAILABLE: 'The service is temporarily unavailable. Please try again shortly.',
};

const STATUS_MESSAGES: Record<number, string> = {
  400: 'Some details are not valid. Please check them and try again.',
  404: 'We could not find what you were looking for.',
  409: 'This action conflicts with the current state of your order. Refresh and try again.',
  422: 'This order breaks a pricing or coupon rule.',
  429: 'Too many requests. Please wait a moment and try again.',
  503: 'The service is temporarily unavailable. Please try again shortly.',
};

const GENERIC_MESSAGE = 'Something went wrong. Please try again.';

/**
 * The message shown to the customer: a known code wins; otherwise the server's own message for
 * 4xx answers (it explains business rules such as coupon reasons); otherwise a message per status.
 */
export function messageFor(status: number, code: string, serverMessage?: string): string {
  const known = CODE_MESSAGES[code];
  if (known) return known;
  if (status >= 400 && status < 500 && serverMessage) return serverMessage;
  return STATUS_MESSAGES[status] ?? GENERIC_MESSAGE;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';
  /** HTTP status; 0 when no response was received. */
  readonly status: number;
  /** Machine-readable code from the body, or a client code (NETWORK_ERROR, TIMEOUT, ...). */
  readonly code: string;
  /** Text safe to show to the customer. */
  readonly userMessage: string;
  /** The full error body, for details such as reason codes or the new totals of PRICE_CHANGED. */
  readonly body: ApiErrorBody | undefined;
  /** The API's request id (x-request-id), useful in support messages. */
  readonly requestId: string | undefined;

  constructor(init: {
    status: number;
    code: string;
    body?: ApiErrorBody | undefined;
    requestId?: string | undefined;
    cause?: unknown;
  }) {
    const userMessage = messageFor(init.status, init.code, init.body?.message);
    super(init.body?.message ?? userMessage, { cause: init.cause });
    this.status = init.status;
    this.code = init.code;
    this.userMessage = userMessage;
    this.body = init.body;
    this.requestId = init.requestId;
  }

  /** True for answers the customer can fix or that a retry will not change (4xx). */
  get isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { code?: unknown }).code === 'string'
  );
}

/** A message for any thrown value, for places that display errors generically. */
export function toUserMessage(error: unknown): string {
  return isApiError(error) ? error.userMessage : GENERIC_MESSAGE;
}
