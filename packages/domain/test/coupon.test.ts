import { describe, expect, it } from 'vitest';
import {
  type CouponLine,
  checkCouponAvailability,
  couponUsesRemaining,
  discountPercentageToBps,
  evaluateCoupon,
  isValidCouponData,
} from '../src/coupon.js';
import { NOW, coupon, ms } from './helpers.js';

const furniture = (lineNetMinor: number): CouponLine => ({ category: 'furniture', lineNetMinor });
const electronics = (lineNetMinor: number): CouponLine => ({
  category: 'electronics',
  lineNetMinor,
});
const uncategorised = (lineNetMinor: number): CouponLine => ({ category: null, lineNetMinor });
const unused = { used: 0 };

describe('evaluateCoupon: reason codes', () => {
  it('COUPON_NOT_FOUND when the customer has no coupon with that code', () => {
    expect(evaluateCoupon(null, [furniture(1000)], unused, NOW)).toEqual({
      ok: false,
      reason: 'COUPON_NOT_FOUND',
    });
  });

  it('EXPIRED when the expired flag is set', () => {
    const result = evaluateCoupon(coupon({ expired: true }), [furniture(1000)], unused, NOW);
    expect(result).toEqual({ ok: false, reason: 'EXPIRED' });
  });

  it('EXPIRED from validUntil (exclusive end)', () => {
    const at = (validUntil: Date) =>
      evaluateCoupon(coupon({ validUntil }), [furniture(1000)], unused, NOW);
    expect(at(NOW)).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(at(ms(-1))).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(at(ms(1)).ok).toBe(true);
  });

  it('NOT_STARTED before validFrom (inclusive start)', () => {
    const at = (validFrom: Date) =>
      evaluateCoupon(coupon({ validFrom }), [furniture(1000)], unused, NOW);
    expect(at(ms(1))).toEqual({ ok: false, reason: 'NOT_STARTED' });
    expect(at(NOW).ok).toBe(true);
  });

  it('USAGE_LIMIT_REACHED when reserved + redeemed uses reach maxUses (single-use by default)', () => {
    expect(evaluateCoupon(coupon(), [furniture(1000)], { used: 1 }, NOW)).toEqual({
      ok: false,
      reason: 'USAGE_LIMIT_REACHED',
    });
    const multi = coupon({ maxUses: 2 });
    expect(evaluateCoupon(multi, [furniture(1000)], { used: 1 }, NOW).ok).toBe(true);
    expect(evaluateCoupon(multi, [furniture(1000)], { used: 2 }, NOW)).toEqual({
      ok: false,
      reason: 'USAGE_LIMIT_REACHED',
    });
  });

  it('COUPON_RESERVED when no use is left but some are only reserved by unpaid orders', () => {
    const lines = [furniture(1000)];
    expect(evaluateCoupon(coupon(), lines, { used: 1, redeemed: 0 }, NOW)).toEqual({
      ok: false,
      reason: 'COUPON_RESERVED',
    });
    expect(evaluateCoupon(coupon(), lines, { used: 1, redeemed: 1 }, NOW)).toMatchObject({
      reason: 'USAGE_LIMIT_REACHED',
    });
    const multi = coupon({ maxUses: 2 });
    // One paid, one held: the held use can still come back.
    expect(evaluateCoupon(multi, lines, { used: 2, redeemed: 1 }, NOW)).toMatchObject({
      reason: 'COUPON_RESERVED',
    });
    expect(evaluateCoupon(multi, lines, { used: 2, redeemed: 2 }, NOW)).toMatchObject({
      reason: 'USAGE_LIMIT_REACHED',
    });
    // Uses left: reservations do not matter.
    expect(evaluateCoupon(multi, lines, { used: 1, redeemed: 0 }, NOW).ok).toBe(true);
  });

  it('CATEGORY_MISMATCH when no line is in the coupon category', () => {
    const furnitureOnly = coupon({ category: 'furniture' });
    expect(evaluateCoupon(furnitureOnly, [electronics(1000)], unused, NOW)).toEqual({
      ok: false,
      reason: 'CATEGORY_MISMATCH',
    });
    // A null-category product matches only null-category coupons.
    expect(evaluateCoupon(furnitureOnly, [uncategorised(1000)], unused, NOW)).toEqual({
      ok: false,
      reason: 'CATEGORY_MISMATCH',
    });
  });

  it('MIN_SUBTOTAL_NOT_MET counts only eligible lines; the minimum itself passes', () => {
    const rules = coupon({ category: 'furniture', minSubtotalMinor: 1000 });
    expect(evaluateCoupon(rules, [furniture(999), electronics(50_000)], unused, NOW)).toEqual({
      ok: false,
      reason: 'MIN_SUBTOTAL_NOT_MET',
    });
    expect(evaluateCoupon(rules, [furniture(1000), electronics(50_000)], unused, NOW).ok).toBe(
      true,
    );
  });

  it('INVALID_COUPON for a discount outside 1–100% or otherwise broken data', () => {
    for (const discountPercentage of [0, -10, 100.01, 101, Number.NaN, 12.345, 0.5]) {
      expect(
        evaluateCoupon(coupon({ discountPercentage }), [furniture(1000)], unused, NOW),
      ).toEqual({ ok: false, reason: 'INVALID_COUPON' });
    }
    for (const broken of [
      coupon({ maxUses: 0 }),
      coupon({ maxUses: 1.5 }),
      coupon({ maxDiscountMinor: 0 }),
      coupon({ minSubtotalMinor: -1 }),
      coupon({ validFrom: NOW, validUntil: NOW }),
    ]) {
      expect(evaluateCoupon(broken, [furniture(1000)], unused, NOW)).toEqual({
        ok: false,
        reason: 'INVALID_COUPON',
      });
    }
  });

  it('checks reasons in a fixed order, first failure wins', () => {
    const lines = [electronics(100)];
    // invalid data beats everything
    expect(
      evaluateCoupon(coupon({ discountPercentage: 0, expired: true }), lines, { used: 9 }, NOW),
    ).toMatchObject({ reason: 'INVALID_COUPON' });
    // expired beats not started, usage, category and minimum
    expect(
      evaluateCoupon(
        coupon({
          expired: true,
          validFrom: ms(1),
          category: 'furniture',
          minSubtotalMinor: 10_000,
        }),
        lines,
        { used: 1 },
        NOW,
      ),
    ).toMatchObject({ reason: 'EXPIRED' });
    // not started beats usage
    expect(evaluateCoupon(coupon({ validFrom: ms(1) }), lines, { used: 1 }, NOW)).toMatchObject({
      reason: 'NOT_STARTED',
    });
    // usage beats category
    expect(
      evaluateCoupon(coupon({ category: 'furniture' }), lines, { used: 1 }, NOW),
    ).toMatchObject({ reason: 'USAGE_LIMIT_REACHED' });
    // category beats minimum spend
    expect(
      evaluateCoupon(
        coupon({ category: 'furniture', minSubtotalMinor: 10_000 }),
        lines,
        unused,
        NOW,
      ),
    ).toMatchObject({ reason: 'CATEGORY_MISMATCH' });
  });
});

describe('evaluateCoupon: discount and allocation', () => {
  it('discounts only the eligible lines', () => {
    const result = evaluateCoupon(
      coupon({ category: 'furniture', discountPercentage: 10 }),
      [furniture(20_000), electronics(4_999)],
      unused,
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      lineDiscounts: [2_000, 0],
      discountTotalMinor: 2_000,
      eligibleSubtotalMinor: 20_000,
      capped: false,
    });
  });

  it('a null-category coupon discounts every line, including uncategorised products', () => {
    const result = evaluateCoupon(
      coupon({ discountPercentage: 50 }),
      [furniture(1000), electronics(1000), uncategorised(1000)],
      unused,
      NOW,
    );
    expect(result).toMatchObject({
      ok: true,
      lineDiscounts: [500, 500, 500],
      discountTotalMinor: 1500,
    });
  });

  it('rounds the order discount once (half-up) and spreads it with largest remainder', () => {
    // 315 × 10% = 31.5 → 32. Rounding per line would give 3 × 11 = 33 instead.
    const result = evaluateCoupon(
      coupon(),
      [furniture(105), furniture(105), furniture(105)],
      unused,
      NOW,
    );
    expect(result).toMatchObject({ ok: true, discountTotalMinor: 32, lineDiscounts: [11, 11, 10] });
  });

  it('supports fractional percentages without floating point error', () => {
    const at = (net: number) =>
      evaluateCoupon(coupon({ discountPercentage: 12.5 }), [furniture(net)], unused, NOW);
    expect(at(1000)).toMatchObject({ discountTotalMinor: 125 });
    expect(at(1001)).toMatchObject({ discountTotalMinor: 125 }); // 125.125
    expect(at(1004)).toMatchObject({ discountTotalMinor: 126 }); // 125.5 → 126
  });

  it('applies the cap and spreads the capped total so the lines add up exactly', () => {
    const result = evaluateCoupon(
      coupon({ discountPercentage: 50, maxDiscountMinor: 1000 }),
      [furniture(3333), furniture(3333), furniture(3334)],
      unused,
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      lineDiscounts: [333, 333, 334],
      discountTotalMinor: 1000,
      eligibleSubtotalMinor: 10_000,
      capped: true,
    });
  });

  it('does not flag the cap when the discount is at or below it', () => {
    const result = evaluateCoupon(
      coupon({ discountPercentage: 10, maxDiscountMinor: 100 }),
      [furniture(1000)],
      unused,
      NOW,
    );
    expect(result).toMatchObject({ discountTotalMinor: 100, capped: false });
  });

  it('the same coupon gives different results on two baskets (cap and minimum spend)', () => {
    const rules = coupon({
      discountPercentage: 20,
      minSubtotalMinor: 5_000,
      maxDiscountMinor: 2_000,
    });
    expect(evaluateCoupon(rules, [furniture(4_000)], unused, NOW)).toMatchObject({
      reason: 'MIN_SUBTOTAL_NOT_MET',
    });
    expect(evaluateCoupon(rules, [furniture(6_000)], unused, NOW)).toMatchObject({
      discountTotalMinor: 1_200,
      capped: false,
    });
    expect(evaluateCoupon(rules, [furniture(50_000)], unused, NOW)).toMatchObject({
      discountTotalMinor: 2_000,
      capped: true,
    });
  });

  it('a 100% coupon makes the eligible lines free, never negative', () => {
    const result = evaluateCoupon(
      coupon({ discountPercentage: 100 }),
      [furniture(999)],
      unused,
      NOW,
    );
    expect(result).toMatchObject({ ok: true, lineDiscounts: [999], discountTotalMinor: 999 });
  });

  it('handles eligible lines that are free', () => {
    const result = evaluateCoupon(coupon(), [furniture(0)], unused, NOW);
    expect(result).toMatchObject({ ok: true, lineDiscounts: [0], discountTotalMinor: 0 });
  });
});

describe('coupon data and availability helpers', () => {
  it('converts percentages to basis points', () => {
    expect(discountPercentageToBps(1)).toBe(100);
    expect(discountPercentageToBps(12.5)).toBe(1250);
    expect(discountPercentageToBps(0.07 * 100)).toBe(700);
    expect(discountPercentageToBps(100)).toBe(10_000);
    expect(discountPercentageToBps(0.99)).toBeNull();
    expect(discountPercentageToBps(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('validates coupon data', () => {
    expect(isValidCouponData(coupon())).toBe(true);
    expect(isValidCouponData(coupon({ discountPercentage: 101 }))).toBe(false);
  });

  it('reports basket-independent availability for the customer lookup', () => {
    expect(checkCouponAvailability(coupon(), unused, NOW)).toBeNull();
    expect(checkCouponAvailability(coupon({ expired: true }), unused, NOW)).toBe('EXPIRED');
    expect(checkCouponAvailability(coupon({ validFrom: ms(1) }), unused, NOW)).toBe('NOT_STARTED');
    expect(checkCouponAvailability(coupon(), { used: 1 }, NOW)).toBe('USAGE_LIMIT_REACHED');
    expect(checkCouponAvailability(coupon(), { used: 1, redeemed: 1 }, NOW)).toBe(
      'USAGE_LIMIT_REACHED',
    );
    expect(checkCouponAvailability(coupon(), { used: 1, redeemed: 0 }, NOW)).toBe(
      'COUPON_RESERVED',
    );
    expect(checkCouponAvailability(coupon({ discountPercentage: 150 }), unused, NOW)).toBe(
      'INVALID_COUPON',
    );
  });

  it('counts remaining uses, never below zero', () => {
    expect(couponUsesRemaining(coupon({ maxUses: 2 }), { used: 1 })).toBe(1);
    expect(couponUsesRemaining(coupon({ maxUses: 1 }), { used: 3 })).toBe(0);
  });
});
