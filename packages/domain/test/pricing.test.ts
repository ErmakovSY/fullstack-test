import { exampleOrder } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { DomainInputError } from '../src/money.js';
import {
  type CalculateOrderInput,
  type PricedLine,
  type PricingLineInput,
  calculateOrder,
  resolveUnitPrice,
} from '../src/pricing.js';
import { type VatRateRow, resolveVatRate } from '../src/vat.js';
import { NOW, coupon, line, prng, randomInt } from './helpers.js';

function price<L extends PricingLineInput>(
  lines: L[],
  overrides: Partial<CalculateOrderInput<L>> = {},
) {
  return calculateOrder<L>({
    currency: 'GBP',
    lines,
    coupon: null,
    usage: { used: 0 },
    now: NOW,
    ...overrides,
  });
}

function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
}

const rates: VatRateRow[] = [
  { country: 'GB', taxCategory: 'standard', rateBps: 2000, validFrom: new Date(0), validTo: null },
  { country: 'IE', taxCategory: 'standard', rateBps: 2300, validFrom: new Date(0), validTo: null },
];
const rateFor = (country: 'GB' | 'IE') =>
  resolveVatRate(rates, { country, taxCategory: 'standard', at: NOW })?.rateBps ?? -1;

describe('calculateOrder', () => {
  it('GB delivery: 20% VAT', () => {
    const result = ok(
      price([line({ productId: 'p1', unitNetMinor: 10_000, vatRateBps: rateFor('GB') })]),
    );
    expect(result.totals).toEqual({
      subtotalNetMinor: 10_000,
      discountTotalMinor: 0,
      vatTotalMinor: 2_000,
      totalMinor: 12_000,
    });
  });

  it('IE delivery: 23% VAT, in EUR', () => {
    const result = ok(
      price([line({ productId: 'p1', unitNetMinor: 10_000, vatRateBps: rateFor('IE') })], {
        currency: 'EUR',
      }),
    );
    expect(result.currency).toBe('EUR');
    expect(result.totals.vatTotalMinor).toBe(2_300);
    expect(result.totals.totalMinor).toBe(12_300);
  });

  it('delivery country different from the profile: GBP customer shipping to IE pays IE VAT in GBP', () => {
    const result = ok(
      price(
        [line({ productId: 'p1', unitNetMinor: 4_999, quantity: 3, vatRateBps: rateFor('IE') })],
        {
          currency: 'GBP',
        },
      ),
    );
    // 14 997 × 23% = 3449.31 → 3449
    expect(result.currency).toBe('GBP');
    expect(result.lines[0]).toMatchObject({
      lineNetMinor: 14_997,
      vatRateBps: 2300,
      vatMinor: 3_449,
    });
    expect(result.totals.totalMinor).toBe(18_446);
  });

  it('computes VAT per line, so mixed rates (standard and zero) work in one basket', () => {
    const result = ok(
      price([
        line({ productId: 'std', unitNetMinor: 1_000, vatRateBps: 2000 }),
        line({ productId: 'zero', unitNetMinor: 1_000, taxCategory: 'zero', vatRateBps: 0 }),
      ]),
    );
    expect(result.lines.map((l) => l.vatMinor)).toEqual([200, 0]);
    expect(result.totals).toMatchObject({ vatTotalMinor: 200, totalMinor: 2_200 });
  });

  it('rounds VAT half-up per line and sums the lines (no rounding of totals)', () => {
    // Each line: 50 × 23% = 11.5 → 12. Rounding the total (34.5 → 35) would differ from 36.
    const result = ok(
      price(
        ['a', 'b', 'c'].map((id) => line({ productId: id, unitNetMinor: 50, vatRateBps: 2300 })),
        { currency: 'EUR' },
      ),
    );
    expect(result.lines.map((l) => l.vatMinor)).toEqual([12, 12, 12]);
    expect(result.totals.vatTotalMinor).toBe(36);
  });

  it('applies the coupon to the discounted net before VAT, matching the shared example order', () => {
    const lines = exampleOrder.lines.map((l) => ({
      productId: l.productId,
      name: l.name,
      category: l.category,
      unitNetMinor: l.unitNetMinor,
      quantity: l.quantity,
      taxCategory: l.taxCategory,
      vatRateBps: l.vatRateBps,
    }));
    const result = ok(
      price(lines, {
        coupon: { code: 'FURN10', rules: coupon({ code: 'FURN10', category: 'furniture' }) },
      }),
    );
    expect(result.totals).toEqual(exampleOrder.totals);
    expect(result.lines).toEqual(exampleOrder.lines);
    expect(result.coupon).toEqual({ code: 'FURN10', discountTotalMinor: 2_000, capped: false });
  });

  it('keeps the caller’s snapshot fields on each line', () => {
    const result = ok(
      price([{ ...line({ productId: 'p1' }), name: 'Desk', vatRateSource: 'database' }]),
    );
    expect(result.lines[0]).toMatchObject({ name: 'Desk', vatRateSource: 'database' });
  });

  it('allocates a capped discount with largest remainder and VAT follows the discounted lines', () => {
    const result = ok(
      price(
        [
          line({ productId: 'a', unitNetMinor: 3_333 }),
          line({ productId: 'b', unitNetMinor: 3_333 }),
          line({ productId: 'c', unitNetMinor: 3_334 }),
        ],
        {
          coupon: {
            code: 'BIG',
            rules: coupon({ discountPercentage: 50, maxDiscountMinor: 1_000 }),
          },
        },
      ),
    );
    expect(result.lines.map((l) => l.discountMinor)).toEqual([333, 333, 334]);
    expect(result.lines.map((l) => l.discountedNetMinor)).toEqual([3_000, 3_000, 3_000]);
    expect(result.totals).toEqual({
      subtotalNetMinor: 10_000,
      discountTotalMinor: 1_000,
      vatTotalMinor: 1_800,
      totalMinor: 10_800,
    });
    expect(result.coupon?.capped).toBe(true);
  });

  it('returns the coupon reason code instead of totals when the coupon fails', () => {
    expect(
      price([line({ productId: 'p1', category: 'electronics' })], {
        coupon: { code: 'FURN', rules: coupon({ category: 'furniture' }) },
      }),
    ).toEqual({ ok: false, couponCode: 'FURN', reason: 'CATEGORY_MISMATCH' });
    expect(price([line({ productId: 'p1' })], { coupon: { code: 'NOPE', rules: null } })).toEqual({
      ok: false,
      couponCode: 'NOPE',
      reason: 'COUPON_NOT_FOUND',
    });
    expect(
      price([line({ productId: 'p1' })], {
        coupon: { code: 'ONCE', rules: coupon() },
        usage: { used: 1 },
      }),
    ).toMatchObject({ ok: false, reason: 'USAGE_LIMIT_REACHED' });
  });

  it('a 100% coupon gives a zero total, never a negative one', () => {
    const result = ok(
      price([line({ productId: 'p1', unitNetMinor: 999 })], {
        coupon: { code: 'FREE', rules: coupon({ discountPercentage: 100 }) },
      }),
    );
    expect(result.totals).toEqual({
      subtotalNetMinor: 999,
      discountTotalMinor: 999,
      vatTotalMinor: 0,
      totalMinor: 0,
    });
  });

  it('rejects invalid lines (programming errors, not business failures)', () => {
    expect(() => price([])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1', quantity: 0 })])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1', quantity: 100 })])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1', quantity: 1.5 })])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1', unitNetMinor: -1 })])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1', unitNetMinor: 10.5 })])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1', vatRateBps: 2000.5 })])).toThrow(DomainInputError);
    expect(() => price([line({ productId: 'p1' }), line({ productId: 'p1' })])).toThrow(/merge/);
  });

  it('totals always add up, discounts never exceed line nets (1000 random baskets)', () => {
    const random = prng(7);
    const categories = ['furniture', 'electronics', null] as const;
    for (let run = 0; run < 1000; run += 1) {
      const lines = Array.from({ length: randomInt(random, 1, 6) }, (_, i) =>
        line({
          productId: `p${i}`,
          category: categories[randomInt(random, 0, 2)] ?? null,
          unitNetMinor: randomInt(random, 0, 250_000),
          quantity: randomInt(random, 1, 99),
          vatRateBps: [0, 2000, 2300][randomInt(random, 0, 2)] ?? 0,
        }),
      );
      const rules = coupon({
        category: categories[randomInt(random, 0, 2)] ?? null,
        discountPercentage: randomInt(random, 100, 10_000) / 100,
        maxDiscountMinor: random() < 0.5 ? null : randomInt(random, 1, 100_000),
      });
      const result = price(lines, { coupon: { code: 'R', rules } });
      if (!result.ok) {
        expect(result.reason).toBe('CATEGORY_MISMATCH');
        continue;
      }
      const sum = (pick: (l: PricedLine<PricingLineInput>) => number) =>
        result.lines.reduce((total, l) => total + pick(l), 0);
      expect(result.totals.subtotalNetMinor).toBe(sum((l) => l.lineNetMinor));
      expect(result.totals.discountTotalMinor).toBe(sum((l) => l.discountMinor));
      expect(result.totals.discountTotalMinor).toBe(result.coupon?.discountTotalMinor);
      expect(result.totals.vatTotalMinor).toBe(sum((l) => l.vatMinor));
      expect(result.totals.totalMinor).toBe(
        result.totals.subtotalNetMinor -
          result.totals.discountTotalMinor +
          result.totals.vatTotalMinor,
      );
      if (rules.maxDiscountMinor !== null) {
        expect(result.totals.discountTotalMinor).toBeLessThanOrEqual(rules.maxDiscountMinor);
      }
      for (const l of result.lines) {
        expect(l.discountMinor).toBeGreaterThanOrEqual(0);
        expect(l.discountMinor).toBeLessThanOrEqual(l.lineNetMinor);
        expect(Number.isInteger(l.vatMinor)).toBe(true);
        expect(l.lineTotalMinor).toBe(l.discountedNetMinor + l.vatMinor);
      }
    }
  });
});

describe('resolveUnitPrice', () => {
  it('picks the price in the customer currency (EUR vs GBP)', () => {
    expect(resolveUnitPrice({ gbpMinor: 1_000, eurMinor: 1_200 }, 'GBP')).toBe(1_000);
    expect(resolveUnitPrice({ gbpMinor: 1_000, eurMinor: 1_200 }, 'EUR')).toBe(1_200);
  });

  it('returns null when the product has no price in that currency (not purchasable)', () => {
    expect(resolveUnitPrice({ gbpMinor: 1_000 }, 'EUR')).toBeNull();
    expect(resolveUnitPrice({ eurMinor: 1_200, gbpMinor: null }, 'GBP')).toBeNull();
    expect(resolveUnitPrice({}, 'GBP')).toBeNull();
  });

  it('accepts a zero price and rejects malformed ones', () => {
    expect(resolveUnitPrice({ gbpMinor: 0 }, 'GBP')).toBe(0);
    expect(() => resolveUnitPrice({ gbpMinor: 9.99 }, 'GBP')).toThrow(DomainInputError);
  });
});
