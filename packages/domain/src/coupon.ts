// Coupon evaluation: one pure function checks every rule and allocates the discount.
import type { CouponReasonCode, ProductCategory } from '@fena/shared';
import { allocateLargestRemainder } from './allocation.js';
import { assertMinorUnits, divideRoundHalfUp, sumMinor, toSafeNumber } from './money.js';

/** A customer's coupon. Every rule except the usage limit is nullable (null = no restriction). */
export interface CouponRules {
  code: string;
  /** 1 to 100, up to two decimals. Anything else is invalid data and is rejected. */
  discountPercentage: number;
  /** null discounts every line; otherwise only lines of this category. */
  category: ProductCategory;
  expired: boolean;
  /** Total redemptions allowed (reserved + redeemed). Defaults to 1 in the data; never unlimited. */
  maxUses: number;
  /** Minimum net subtotal of the eligible lines. */
  minSubtotalMinor: number | null;
  /** Cap on the total discount. */
  maxDiscountMinor: number | null;
  /** Inclusive start. */
  validFrom: Date | null;
  /** Exclusive end: the coupon is expired from this instant. */
  validUntil: Date | null;
}

/** Uses taken by other orders: coupon_redemptions rows that are `reserved` or `redeemed`. */
export interface CouponUsage {
  used: number;
  /**
   * How many of `used` are `redeemed` (paid). The rest are reserved by open, unpaid orders and come
   * back if those orders expire. Omitted means every use is treated as redeemed.
   */
  redeemed?: number;
}

export interface CouponLine {
  category: ProductCategory;
  /** Net before discount (unit net × quantity). */
  lineNetMinor: number;
}

export type CouponEvaluation =
  | {
      ok: true;
      /** Discount per input line, in input order; 0 for lines outside the coupon category. */
      lineDiscounts: number[];
      discountTotalMinor: number;
      eligibleSubtotalMinor: number;
      /** True when maxDiscountMinor reduced the discount. */
      capped: boolean;
    }
  | { ok: false; reason: CouponReasonCode };

const PERCENT_TO_BPS = 100;

/** The percentage as basis points (12.5% → 1250), or null when it is not 1–100 with ≤ 2 decimals. */
export function discountPercentageToBps(percentage: number): number | null {
  if (!Number.isFinite(percentage)) return null;
  const bps = Math.round(percentage * PERCENT_TO_BPS);
  if (Math.abs(percentage * PERCENT_TO_BPS - bps) > 1e-6) return null;
  if (bps < 100 || bps > 10_000) return null;
  return bps;
}

/** Data validation: the coupon's own fields make sense, independent of time and basket. */
export function isValidCouponData(coupon: CouponRules): boolean {
  if (discountPercentageToBps(coupon.discountPercentage) === null) return false;
  if (!Number.isSafeInteger(coupon.maxUses) || coupon.maxUses < 1) return false;
  if (
    coupon.minSubtotalMinor !== null &&
    (!Number.isSafeInteger(coupon.minSubtotalMinor) || coupon.minSubtotalMinor < 0)
  ) {
    return false;
  }
  if (
    coupon.maxDiscountMinor !== null &&
    (!Number.isSafeInteger(coupon.maxDiscountMinor) || coupon.maxDiscountMinor < 1)
  ) {
    return false;
  }
  if (
    coupon.validFrom !== null &&
    coupon.validUntil !== null &&
    coupon.validFrom.getTime() >= coupon.validUntil.getTime()
  ) {
    return false;
  }
  return true;
}

export function couponUsesRemaining(coupon: CouponRules, usage: CouponUsage): number {
  return Math.max(0, coupon.maxUses - usage.used);
}

/**
 * Basket-independent checks, in order: INVALID_COUPON, EXPIRED, NOT_STARTED, then
 * USAGE_LIMIT_REACHED or COUPON_RESERVED. With no use left, COUPON_RESERVED means at least one use
 * is only reserved by an open (unpaid) order and comes back if that order expires;
 * USAGE_LIMIT_REACHED means every use is redeemed.
 * Used by the customer lookup to mark coupons that cannot be used whatever the basket.
 */
export function checkCouponAvailability(
  coupon: CouponRules,
  usage: CouponUsage,
  now: Date,
): CouponReasonCode | null {
  if (!isValidCouponData(coupon)) return 'INVALID_COUPON';
  if (coupon.expired) return 'EXPIRED';
  if (coupon.validUntil !== null && now.getTime() >= coupon.validUntil.getTime()) return 'EXPIRED';
  if (coupon.validFrom !== null && now.getTime() < coupon.validFrom.getTime()) return 'NOT_STARTED';
  if (couponUsesRemaining(coupon, usage) === 0) {
    const redeemed = usage.redeemed ?? usage.used;
    return redeemed >= coupon.maxUses ? 'USAGE_LIMIT_REACHED' : 'COUPON_RESERVED';
  }
  return null;
}

/** Whether a line is in the coupon's scope: null coupon category matches everything. */
export function isLineEligible(couponCategory: ProductCategory, lineCategory: ProductCategory) {
  return couponCategory === null || couponCategory === lineCategory;
}

/**
 * Evaluates a coupon against a basket.
 *
 * `coupon` is null when the code does not belong to this customer (COUPON_NOT_FOUND). Checks run
 * in a fixed order and the first failure is returned: INVALID_COUPON, EXPIRED, NOT_STARTED,
 * USAGE_LIMIT_REACHED or COUPON_RESERVED, CATEGORY_MISMATCH, MIN_SUBTOTAL_NOT_MET.
 *
 * Discount = eligible net subtotal × percentage, rounded half-up, capped at maxDiscountMinor, then
 * spread over the eligible lines in proportion to their net with largest-remainder rounding, so
 * the line discounts add up exactly to the total.
 */
export function evaluateCoupon(
  coupon: CouponRules | null,
  lines: readonly CouponLine[],
  usage: CouponUsage,
  now: Date,
): CouponEvaluation {
  if (coupon === null) return { ok: false, reason: 'COUPON_NOT_FOUND' };
  lines.forEach((line, index) =>
    assertMinorUnits(line.lineNetMinor, `lines[${index}].lineNetMinor`),
  );

  const unavailable = checkCouponAvailability(coupon, usage, now);
  if (unavailable !== null) return { ok: false, reason: unavailable };

  const eligible = lines.map((line) => isLineEligible(coupon.category, line.category));
  if (!eligible.some(Boolean)) return { ok: false, reason: 'CATEGORY_MISMATCH' };

  const weights = lines.map((line, index) => (eligible[index] ? line.lineNetMinor : 0));
  const eligibleSubtotalMinor = sumMinor(weights);
  if (coupon.minSubtotalMinor !== null && eligibleSubtotalMinor < coupon.minSubtotalMinor) {
    return { ok: false, reason: 'MIN_SUBTOTAL_NOT_MET' };
  }

  // Validated above, so the percentage converts.
  const bps = discountPercentageToBps(coupon.discountPercentage) ?? 0;
  const uncapped = toSafeNumber(
    divideRoundHalfUp(BigInt(eligibleSubtotalMinor) * BigInt(bps), 10_000n),
    'discount',
  );
  const capped = coupon.maxDiscountMinor !== null && uncapped > coupon.maxDiscountMinor;
  const discountTotalMinor = capped ? (coupon.maxDiscountMinor ?? uncapped) : uncapped;

  return {
    ok: true,
    lineDiscounts:
      eligibleSubtotalMinor === 0
        ? weights.map(() => 0)
        : allocateLargestRemainder(discountTotalMinor, weights),
    discountTotalMinor,
    eligibleSubtotalMinor,
    capped,
  };
}
