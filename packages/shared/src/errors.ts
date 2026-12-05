// Machine-readable error codes, their HTTP statuses, and the reason codes carried in error details.
import { z } from 'zod';

/**
 * Why a coupon cannot be applied. Returned by the domain's `evaluateCoupon`, shown on the preview
 * (status 200) and in a 422 `COUPON_REJECTED` error on order creation.
 *
 * Checked in this order, first failure wins: INVALID_COUPON, EXPIRED, NOT_STARTED,
 * USAGE_LIMIT_REACHED or COUPON_RESERVED, CATEGORY_MISMATCH, MIN_SUBTOTAL_NOT_MET.
 * COUPON_NOT_FOUND means the code does not belong to this customer.
 */
export const COUPON_REASON_CODES = [
  'COUPON_NOT_FOUND',
  'INVALID_COUPON',
  'EXPIRED',
  'NOT_STARTED',
  'USAGE_LIMIT_REACHED',
  'COUPON_RESERVED',
  'CATEGORY_MISMATCH',
  'MIN_SUBTOTAL_NOT_MET',
] as const;
export const CouponReasonCodeSchema = z.enum(COUPON_REASON_CODES).meta({
  id: 'CouponReasonCode',
  description:
    'COUPON_NOT_FOUND: not this customer’s code. INVALID_COUPON: bad coupon data (discount outside 1–100%). EXPIRED: expired flag set or validUntil passed. NOT_STARTED: before validFrom. USAGE_LIMIT_REACHED: every use (maxUses) redeemed by paid orders. COUPON_RESERVED: no use left, but at least one is only reserved by an open unpaid order and comes back if that order expires. CATEGORY_MISMATCH: no line in the coupon category. MIN_SUBTOTAL_NOT_MET: eligible net subtotal below minSubtotalMinor.',
});
export type CouponReasonCode = z.infer<typeof CouponReasonCodeSchema>;

/** Why a product cannot be bought by this customer. */
export const PRODUCT_UNAVAILABLE_REASONS = ['NO_PRICE_IN_CURRENCY', 'OUT_OF_STOCK'] as const;
export const ProductUnavailableReasonSchema = z
  .enum(PRODUCT_UNAVAILABLE_REASONS)
  .meta({ id: 'ProductUnavailableReason' });
export type ProductUnavailableReason = z.infer<typeof ProductUnavailableReasonSchema>;

/** Every error code the API returns, with its HTTP status. */
export const ERROR_HTTP_STATUS = {
  /** 400: the request failed schema validation (body, query, params or headers). */
  VALIDATION_ERROR: 400,
  /** 401: internal endpoint called without the right token. */
  UNAUTHORIZED: 401,
  /** 401: webhook signature or timestamp invalid. */
  INVALID_SIGNATURE: 401,
  /** 404: no customer with exactly this email (letter case matters). */
  CUSTOMER_NOT_FOUND: 404,
  /** 404: order does not exist, or belongs to another customer. */
  ORDER_NOT_FOUND: 404,
  /** 404: unknown product id on a product detail request. */
  PRODUCT_NOT_FOUND: 404,
  /** 404: unknown route. */
  NOT_FOUND: 404,
  /** 409: the Idempotency-Key was used before with a different request. */
  IDEMPOTENCY_KEY_REUSED: 409,
  /** 409: the total differs from `expectedTotal`; details carry the new preview. */
  PRICE_CHANGED: 409,
  /** 409: not enough stock and selling out of stock is not allowed. */
  OUT_OF_STOCK: 409,
  /** 409: payment started on an order that is not open/pending. */
  ORDER_NOT_PAYABLE: 409,
  /** 409: payment started on an order past its expiry (it is now cancelled/expired). */
  ORDER_EXPIRED: 409,
  /** 409: refund requested on an order that is not confirmed/paid. */
  REFUND_NOT_ALLOWED: 409,
  /** 422: the coupon cannot be applied; details carry the reason code. */
  COUPON_REJECTED: 422,
  /** 422: a line names a product that does not exist or has no price in the customer currency. */
  PRODUCT_NOT_PURCHASABLE: 422,
  /** 429: rate limit reached; `Retry-After` header is set. */
  RATE_LIMITED: 429,
  /** 500: unexpected error. */
  INTERNAL_ERROR: 500,
  /** 502: the payment provider failed or timed out; safe to retry with the same key. */
  PAYMENT_PROVIDER_ERROR: 502,
  /** 503: a required dependency (database, VAT rate source) is unavailable. */
  SERVICE_UNAVAILABLE: 503,
} as const satisfies Record<string, number>;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;
export const ERROR_CODES = Object.keys(ERROR_HTTP_STATUS) as [ErrorCode, ...ErrorCode[]];
export const ErrorCodeSchema = z.enum(ERROR_CODES).meta({ id: 'ErrorCode' });

export function httpStatusForError(code: ErrorCode): number {
  return ERROR_HTTP_STATUS[code];
}
