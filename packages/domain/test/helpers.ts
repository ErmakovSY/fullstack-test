import type { CouponRules } from '../src/coupon.js';
import type { PricingLineInput } from '../src/pricing.js';

/** Fixed clock for every test (unit tests never read the real time). */
export const NOW = new Date('2026-12-04T12:00:00.000Z');
export const ms = (offset: number) => new Date(NOW.getTime() + offset);

export function coupon(overrides: Partial<CouponRules> = {}): CouponRules {
  return {
    code: 'SAVE10',
    discountPercentage: 10,
    category: null,
    expired: false,
    maxUses: 1,
    minSubtotalMinor: null,
    maxDiscountMinor: null,
    validFrom: null,
    validUntil: null,
    ...overrides,
  };
}

export function line(
  overrides: Partial<PricingLineInput> & { productId: string },
): PricingLineInput {
  return {
    category: 'furniture',
    unitNetMinor: 1000,
    quantity: 1,
    taxCategory: 'standard',
    vatRateBps: 2000,
    ...overrides,
  };
}

/** Small deterministic PRNG (mulberry32) for property-style tests. */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomInt(random: () => number, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}
