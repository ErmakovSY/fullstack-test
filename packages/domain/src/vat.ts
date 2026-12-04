// VAT: rates are data with effective dates, looked up by (delivery country, tax category, date),
// and VAT is computed per line on the discounted net, rounded half-up, in integer arithmetic.
import type { Country, TaxCategory } from '@fena/shared';
import { DomainInputError, assertMinorUnits, divideRoundHalfUp, toSafeNumber } from './money.js';

export const BPS_DENOMINATOR = 10_000;

/** One row of the vat_rates table. `validFrom` inclusive, `validTo` exclusive (null = open). */
export interface VatRateRow {
  country: Country;
  taxCategory: TaxCategory;
  rateBps: number;
  validFrom: Date;
  validTo: Date | null;
}

export interface VatRateQuery {
  country: Country;
  taxCategory: TaxCategory;
  at: Date;
}

export function assertRateBps(rateBps: number): void {
  if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > BPS_DENOMINATOR) {
    throw new DomainInputError(`rateBps must be an integer from 0 to 10000, got ${rateBps}`);
  }
}

/** VAT on a net amount: net × rate_bps / 10 000, rounded half-up to minor units. */
export function calculateVat(netMinor: number, rateBps: number): number {
  assertMinorUnits(netMinor, 'netMinor');
  assertRateBps(rateBps);
  return toSafeNumber(
    divideRoundHalfUp(BigInt(netMinor) * BigInt(rateBps), BigInt(BPS_DENOMINATOR)),
    'vat',
  );
}

/** Net plus VAT, e.g. the VAT-inclusive estimate shown in the catalogue. */
export function grossFromNet(netMinor: number, rateBps: number): number {
  return netMinor + calculateVat(netMinor, rateBps);
}

/**
 * The rate row in force for the query, or null when none matches (the caller then falls back to
 * the last known rate or answers 503; it never guesses). When rows overlap, the one with the
 * latest `validFrom` wins, so a newer row supersedes an open-ended older one.
 */
export function resolveVatRate(
  rows: readonly VatRateRow[],
  query: VatRateQuery,
): VatRateRow | null {
  const at = query.at.getTime();
  let best: VatRateRow | null = null;
  for (const row of rows) {
    if (row.country !== query.country || row.taxCategory !== query.taxCategory) continue;
    if (row.validFrom.getTime() > at) continue;
    if (row.validTo !== null && row.validTo.getTime() <= at) continue;
    if (best === null || row.validFrom.getTime() > best.validFrom.getTime()) best = row;
  }
  return best;
}

/** A product without a tax-category mapping is standard-rated. */
export function taxCategoryOrDefault(category: TaxCategory | null | undefined): TaxCategory {
  return category ?? 'standard';
}
