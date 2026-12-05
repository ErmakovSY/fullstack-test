import {
  type Country,
  type Coupon,
  type Currency,
  type OrderStatus,
  PAYMENT_FAILURE_REASONS,
  type PaymentAttemptStatus,
  type PaymentFailureReason,
  type PaymentStatus,
  type ProductCategory,
  type ProductUnavailableReason,
  REFUND_FAILURE_REASONS,
  type RefundFailureReason,
  type RefundStatus,
  type StockLevel,
} from '@fena/shared';
import { type CouponReason, UNKNOWN_COUPON_REASON } from '../api/contract';
import { formatMoney } from './money';

export const COUNTRY_NAMES: Record<Country, string> = {
  GB: 'United Kingdom',
  IE: 'Ireland',
};

export function categoryLabel(category: ProductCategory): string {
  if (category === null) return 'General';
  return category.charAt(0).toUpperCase() + category.slice(1);
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  open: 'Open',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  pending: 'Awaiting payment',
  paid: 'Paid',
  refund_pending: 'Refund pending',
  refunded: 'Refunded',
  expired: 'Expired',
};

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const ORDER_STATUS_TONES: Record<OrderStatus, Tone> = {
  open: 'warning',
  confirmed: 'success',
  cancelled: 'neutral',
  refunded: 'info',
};

export const PAYMENT_STATUS_TONES: Record<PaymentStatus, Tone> = {
  pending: 'warning',
  paid: 'success',
  refund_pending: 'info',
  refunded: 'info',
  expired: 'neutral',
};

export const ATTEMPT_STATUS_LABELS: Record<PaymentAttemptStatus, string> = {
  open: 'Checkout open',
  processing: 'Processing',
  succeeded: 'Succeeded',
  failed: 'Failed',
  canceled: 'Cancelled',
};

export const REFUND_STATUS_LABELS: Record<RefundStatus, string> = {
  pending: 'Processing',
  succeeded: 'Refunded',
  failed: 'Failed',
};

export const STOCK_LEVEL_LABELS: Record<StockLevel, string> = {
  in_stock: 'In stock',
  low: 'Only a few left',
  out_of_stock: 'Out of stock',
  backorder: 'Available on backorder',
};

export function productUnavailableMessage(
  reason: ProductUnavailableReason,
  currency: Currency,
): string {
  return reason === 'NO_PRICE_IN_CURRENCY' ? `Not sold in ${currency}` : 'Out of stock';
}

/**
 * Why a coupon cannot be used. `coupon` and `currency` add figures (minimum spend). A code newer
 * than this bundle (UNKNOWN_COUPON_REASON) gets a generic sentence.
 */
export function couponReasonMessage(
  reason: CouponReason,
  coupon?: Pick<Coupon, 'category' | 'minSubtotalMinor'>,
  currency?: Currency,
): string {
  switch (reason) {
    case 'COUPON_NOT_FOUND':
      return 'This coupon is not on your account.';
    case 'INVALID_COUPON':
      return 'This coupon is not valid.';
    case 'EXPIRED':
      return 'This coupon has expired.';
    case 'NOT_STARTED':
      return 'This coupon is not valid yet.';
    case 'USAGE_LIMIT_REACHED':
      return 'This coupon has already been used.';
    case 'COUPON_RESERVED':
      return 'This coupon is held by an unpaid order. Pay that order, or it will be released when the order expires.';
    case 'CATEGORY_MISMATCH':
      return coupon?.category
        ? `Only for ${coupon.category} items, and none are in your cart.`
        : 'No item in your cart is eligible for this coupon.';
    case 'MIN_SUBTOTAL_NOT_MET':
      return coupon?.minSubtotalMinor !== null && coupon?.minSubtotalMinor !== undefined && currency
        ? `Needs at least ${formatMoney(coupon.minSubtotalMinor, currency)} of eligible items (before VAT).`
        : 'Your eligible items do not reach the minimum spend for this coupon.';
    case UNKNOWN_COUPON_REASON:
      return 'This coupon cannot be used right now.';
  }
}

const PAYMENT_FAILURE_MESSAGES: Record<PaymentFailureReason, string> = {
  card_declined: 'The card was declined.',
  insufficient_funds: 'The card has insufficient funds.',
  authentication_failed: 'The card authentication (3-D Secure) failed.',
  expired: 'The checkout expired before the payment was completed.',
  provider_error: 'The payment provider had a problem. No money was taken.',
};

const REFUND_FAILURE_MESSAGES: Record<RefundFailureReason, string> = {
  refund_declined_by_bank: 'The bank declined the refund.',
  provider_error: 'The payment provider had a problem processing the refund.',
};

function isKnown<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

/** Plain words for a failed attempt's `failureReason` (PAYMENT_FAILURE_REASONS, free string). */
export function paymentFailureMessage(reason: string | null): string {
  if (reason === null) return 'The payment did not go through.';
  if (isKnown(PAYMENT_FAILURE_REASONS, reason)) return PAYMENT_FAILURE_MESSAGES[reason];
  return `The payment failed (${reason.replace(/_/g, ' ')}).`;
}

/** Plain words for a failed refund's `failureReason` (REFUND_FAILURE_REASONS, free string). */
export function refundFailureMessage(reason: string | null): string {
  if (reason === null) return 'The refund could not be completed.';
  if (isKnown(REFUND_FAILURE_REASONS, reason)) return REFUND_FAILURE_MESSAGES[reason];
  return `The refund failed (${reason.replace(/_/g, ' ')}).`;
}
