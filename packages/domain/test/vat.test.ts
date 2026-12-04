import { describe, expect, it } from 'vitest';
import { DomainInputError } from '../src/money.js';
import { calculateOrder } from '../src/pricing.js';
import {
  type VatRateRow,
  calculateVat,
  grossFromNet,
  resolveVatRate,
  taxCategoryOrDefault,
} from '../src/vat.js';
import { NOW, line, ms } from './helpers.js';

const EPOCH = new Date('2020-01-01T00:00:00.000Z');

/** The seeded rows: standard GB 20%, IE 23%, plus the test-only zero category. */
const seeded: VatRateRow[] = [
  { country: 'GB', taxCategory: 'standard', rateBps: 2000, validFrom: EPOCH, validTo: null },
  { country: 'IE', taxCategory: 'standard', rateBps: 2300, validFrom: EPOCH, validTo: null },
  { country: 'GB', taxCategory: 'zero', rateBps: 0, validFrom: EPOCH, validTo: null },
  { country: 'IE', taxCategory: 'zero', rateBps: 0, validFrom: EPOCH, validTo: null },
];

describe('calculateVat (half-up per line, integer arithmetic)', () => {
  it.each([
    // [net, rateBps, vat]
    [10_000, 2000, 2000],
    [10_000, 2300, 2300],
    [4_999, 2000, 1000], // 999.8 → 1000
    [3, 2000, 1], // 0.6 → 1
    [1, 2000, 0], // 0.2 → 0
    [50, 2300, 12], // 11.5 → 12 (half-up)
    [15, 2300, 3], // 3.45 → 3
    [5, 1000, 1], // 0.5 → 1
    [12_345, 0, 0], // zero rate
    [0, 2300, 0],
    [999_999_999, 2300, 230_000_000], // 229 999 999.77 → 230 000 000, no float error
  ])('VAT on %i at %i bps is %i', (net, rate, vat) => {
    expect(calculateVat(net, rate)).toBe(vat);
  });

  it('rejects invalid amounts and rates', () => {
    expect(() => calculateVat(-1, 2000)).toThrow(DomainInputError);
    expect(() => calculateVat(10.5, 2000)).toThrow(DomainInputError);
    expect(() => calculateVat(10, 20.5)).toThrow(DomainInputError);
    expect(() => calculateVat(10, 10_001)).toThrow(DomainInputError);
  });

  it('computes the VAT-inclusive catalogue estimate', () => {
    expect(grossFromNet(4_999, 2000)).toBe(5_999);
    expect(grossFromNet(4_999, 2300)).toBe(6_149); // 1149.77 → 1150
  });
});

describe('resolveVatRate (country, category, date)', () => {
  it('follows the delivery country: GB 20%, IE 23%', () => {
    expect(
      resolveVatRate(seeded, { country: 'GB', taxCategory: 'standard', at: NOW })?.rateBps,
    ).toBe(2000);
    expect(
      resolveVatRate(seeded, { country: 'IE', taxCategory: 'standard', at: NOW })?.rateBps,
    ).toBe(2300);
  });

  it('returns the zero rate for a zero-rated category', () => {
    expect(resolveVatRate(seeded, { country: 'IE', taxCategory: 'zero', at: NOW })?.rateBps).toBe(
      0,
    );
  });

  it('returns null when no row matches (the caller falls back or answers 503, never guesses)', () => {
    expect(resolveVatRate(seeded, { country: 'GB', taxCategory: 'reduced', at: NOW })).toBeNull();
    expect(resolveVatRate([], { country: 'GB', taxCategory: 'standard', at: NOW })).toBeNull();
  });

  it('applies a future-dated change on its date (validFrom inclusive, validTo exclusive)', () => {
    const change = ms(60_000);
    const rows: VatRateRow[] = [
      { country: 'GB', taxCategory: 'standard', rateBps: 2000, validFrom: EPOCH, validTo: change },
      { country: 'GB', taxCategory: 'standard', rateBps: 2100, validFrom: change, validTo: null },
    ];
    const at = (date: Date) =>
      resolveVatRate(rows, { country: 'GB', taxCategory: 'standard', at: date })?.rateBps;
    expect(at(NOW)).toBe(2000);
    expect(at(ms(59_999))).toBe(2000);
    expect(at(change)).toBe(2100);
    expect(at(ms(3_600_000))).toBe(2100);
  });

  it('lets a newer row supersede an open-ended older one', () => {
    const rows: VatRateRow[] = [
      ...seeded,
      { country: 'GB', taxCategory: 'standard', rateBps: 2200, validFrom: ms(1000), validTo: null },
    ];
    const query = { country: 'GB', taxCategory: 'standard' } as const;
    expect(resolveVatRate(rows, { ...query, at: NOW })?.rateBps).toBe(2000);
    expect(resolveVatRate(rows, { ...query, at: ms(1000) })?.rateBps).toBe(2200);
  });

  it('a later rate change never alters an order priced earlier (snapshot on the line)', () => {
    const rateNow = resolveVatRate(seeded, { country: 'GB', taxCategory: 'standard', at: NOW });
    const priced = calculateOrder({
      currency: 'GBP',
      lines: [line({ productId: 'p1', unitNetMinor: 10_000, vatRateBps: rateNow?.rateBps ?? -1 })],
      coupon: null,
      usage: { used: 0 },
      now: NOW,
    });
    const snapshot = structuredClone(priced);

    const changed: VatRateRow[] = [
      { country: 'GB', taxCategory: 'standard', rateBps: 2000, validFrom: EPOCH, validTo: ms(1) },
      { country: 'GB', taxCategory: 'standard', rateBps: 2500, validFrom: ms(1), validTo: null },
    ];
    expect(
      resolveVatRate(changed, { country: 'GB', taxCategory: 'standard', at: ms(1) })?.rateBps,
    ).toBe(2500);
    // The earlier result is plain data carrying its own rate; nothing re-derives it.
    expect(priced).toEqual(snapshot);
    expect(priced.ok && priced.lines[0]?.vatRateBps).toBe(2000);
    expect(priced.ok && priced.totals.vatTotalMinor).toBe(2000);
  });

  it('treats a product without a tax category mapping as standard', () => {
    expect(taxCategoryOrDefault(undefined)).toBe('standard');
    expect(taxCategoryOrDefault(null)).toBe('standard');
    expect(taxCategoryOrDefault('zero')).toBe('zero');
  });
});
