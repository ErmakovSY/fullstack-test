/**
 * API errors and the messages shown to the customer.
 *
 * Every non-2xx body is `{ code, message, requestId, details? }` (`ApiErrorSchema` in
 * @fena/shared, discriminated on `code`). The client turns every failed call into an ApiError;
 * screens show `error.userMessage` and branch on `error.code`, reading typed details with
 * `error.detailsFor(code)`.
 */
import {
  type ApiError as ApiErrorBody,
  type ApiErrorDetails,
  type DetailedErrorCode,
  type ErrorCode,
  isApiErrorResponse,
} from '@fena/shared';
import { couponReasonMessage } from '../format/labels';

export type { ApiErrorBody };

/** Codes produced by the client itself (no usable answer from the API). */
export const CLIENT_ERROR_CODES = {
  network: 'NETWORK_ERROR',
  timeout: 'TIMEOUT',
  noSession: 'NO_SESSION',
  invalidResponse: 'INVALID_RESPONSE',
} as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[keyof typeof CLIENT_ERROR_CODES];

const CLIENT_MESSAGES: Record<ClientErrorCode, string> = {
  NETWORK_ERROR: 'We could not reach the server. Check your connection and try again.',
  TIMEOUT: 'The server took too long to answer. Please try again.',
  NO_SESSION: 'Please enter your email address first.',
  // Usually a new version of the app was deployed while this page was open.
  INVALID_RESPONSE:
    'Something went wrong. Please reload the page: a new version of the app may be available.',
};

/** One message per API error code: adding a code to @fena/shared fails the typecheck here. */
const API_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: 'Some details are not valid. Please check them and try again.',
  UNAUTHORIZED: 'You are not allowed to do this.',
  INVALID_SIGNATURE: 'You are not allowed to do this.',
  CUSTOMER_NOT_FOUND:
    'We could not find a customer with that email. It must match exactly, including capital letters.',
  ORDER_NOT_FOUND: 'This order does not exist, or it belongs to another customer.',
  PRODUCT_NOT_FOUND: 'This product does not exist.',
  NOT_FOUND: 'We could not find what you were looking for.',
  IDEMPOTENCY_KEY_REUSED:
    'This request clashes with an earlier one. Please refresh the page and try again.',
  PRICE_CHANGED:
    'The total changed since you reviewed your order. Please check the new figures before placing it.',
  OUT_OF_STOCK: 'One or more items are no longer available in the quantity you chose.',
  ORDER_NOT_PAYABLE: 'This order can no longer be paid. Refresh to see its current status.',
  ORDER_EXPIRED: 'This order has expired and can no longer be paid. Please place a new order.',
  REFUND_NOT_ALLOWED: 'A refund is not possible for this order in its current state.',
  COUPON_REJECTED: 'This coupon cannot be used on this order.',
  PRODUCT_NOT_PURCHASABLE: 'Some items in your cart cannot be bought in your currency.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
  PAYMENT_PROVIDER_ERROR:
    'The payment provider is not responding. Please try again in a moment; you will not be charged twice.',
  SERVICE_UNAVAILABLE: 'The service is temporarily unavailable. Please try again shortly.',
};

const STATUS_MESSAGES: Record<number, string> = {
  400: API_MESSAGES.VALIDATION_ERROR,
  404: API_MESSAGES.NOT_FOUND,
  409: 'This action conflicts with the current state of your order. Refresh and try again.',
  422: 'This order breaks a pricing or coupon rule.',
  429: API_MESSAGES.RATE_LIMITED,
  503: API_MESSAGES.SERVICE_UNAVAILABLE,
};

const GENERIC_MESSAGE = 'Something went wrong. Please try again.';

function isKnownApiCode(code: string): code is ErrorCode {
  return Object.hasOwn(API_MESSAGES, code);
}
function isClientCode(code: string): code is ClientErrorCode {
  return Object.hasOwn(CLIENT_MESSAGES, code);
}

/**
 * The message for the customer: a message per known code (with the coupon reason for
 * COUPON_REJECTED); for an unknown code the server's own message on a 4xx; otherwise one per
 * status.
 */
export function messageFor(
  status: number,
  code: string,
  body?: ApiErrorBody,
  serverMessage?: string,
): string {
  if (body?.code === 'COUPON_REJECTED') return couponReasonMessage(body.details.reason);
  if (isKnownApiCode(code)) return API_MESSAGES[code];
  if (isClientCode(code)) return CLIENT_MESSAGES[code];
  if (status >= 400 && status < 500 && serverMessage) return serverMessage;
  return STATUS_MESSAGES[status] ?? GENERIC_MESSAGE;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';
  /** HTTP status; 0 when no response was received. */
  readonly status: number;
  /** API error code, a client code (NETWORK_ERROR, ...), or HTTP_<status> for a foreign body. */
  readonly code: ErrorCode | ClientErrorCode | (string & {});
  /** Text safe to show to the customer. */
  readonly userMessage: string;
  /** The validated error body, when the API sent one. */
  readonly body: ApiErrorBody | undefined;
  /** X-Request-Id (or the body's requestId), useful in support messages. */
  readonly requestId: string | undefined;

  constructor(init: {
    status: number;
    code: string;
    body?: ApiErrorBody | undefined;
    /** Message from a body that is not a contract error body (proxy, older API). */
    serverMessage?: string | undefined;
    requestId?: string | undefined;
    cause?: unknown;
  }) {
    const userMessage = messageFor(init.status, init.code, init.body, init.serverMessage);
    super(init.body?.message ?? init.serverMessage ?? userMessage, { cause: init.cause });
    this.status = init.status;
    this.code = init.code;
    this.userMessage = userMessage;
    this.body = init.body;
    this.requestId = init.requestId ?? init.body?.requestId;
  }

  /** True for answers a retry will not change (4xx). */
  get isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }

  /** Typed details when this error has the given code, otherwise undefined. */
  detailsFor<C extends DetailedErrorCode>(code: C): ApiErrorDetails<C> | undefined {
    const body = this.body;
    if (!body || body.code !== code || !('details' in body)) return undefined;
    return body.details as ApiErrorDetails<C>;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/**
 * True when the API answered but the body did not match the contract this bundle knows. A retry
 * gives the same answer; reloading the page loads the matching bundle.
 */
export function isInvalidResponse(error: unknown): error is ApiError {
  return isApiError(error) && error.code === CLIENT_ERROR_CODES.invalidResponse;
}

/** True when `error` is an ApiError with one of the given codes. */
export function hasErrorCode(error: unknown, ...codes: ErrorCode[]): error is ApiError {
  return isApiError(error) && (codes as string[]).includes(error.code);
}

/** Splits a response body into a contract error body or loose fields. */
export function readErrorBody(payload: unknown): {
  body: ApiErrorBody | undefined;
  looseCode: string | undefined;
  looseMessage: string | undefined;
} {
  if (isApiErrorResponse(payload)) {
    return { body: payload, looseCode: undefined, looseMessage: undefined };
  }
  const loose = typeof payload === 'object' && payload !== null ? payload : {};
  const code = (loose as { code?: unknown }).code;
  const message = (loose as { message?: unknown }).message;
  return {
    body: undefined,
    looseCode: typeof code === 'string' ? code : undefined,
    looseMessage: typeof message === 'string' ? message : undefined,
  };
}

/** A message for any thrown value, for places that display errors generically. */
export function toUserMessage(error: unknown): string {
  return isApiError(error) ? error.userMessage : GENERIC_MESSAGE;
}
