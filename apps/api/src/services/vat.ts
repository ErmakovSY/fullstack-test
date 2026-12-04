// VAT rates as data: read through the VatRateProvider port. DbVatRateProvider caches the rows in
// redis-cache (60 s) and keeps the last rows it loaded, so a failing source falls back to the
// last known rates; with none it answers 503 rather than guess a rate.
import { type VatRateRow, resolveVatRate } from '@fena/domain';
import { type Country, type TaxCategory, type VatRateSource } from '@fena/shared';
import { asc } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { vatRates } from '../db/schema.js';
import { AppError } from '../errors.js';
import { type Cache } from '../infra/cache.js';

export interface VatRateLookup {
  rateBps: number;
  source: VatRateSource;
}

export interface VatRateProvider {
  rateFor(query: { country: Country; taxCategory: TaxCategory; at: Date }): Promise<VatRateLookup>;
  /** Drops cached rates so the next lookup reads the source (internal update endpoint). */
  invalidate(): Promise<void>;
}

export const VAT_CACHE_KEY = 'vat:v1:rates';

interface StoredRow {
  country: Country;
  taxCategory: TaxCategory;
  rateBps: number;
  validFrom: string;
  validTo: string | null;
}

const fromStored = (rows: StoredRow[]): VatRateRow[] =>
  rows.map((r) => ({
    country: r.country,
    taxCategory: r.taxCategory,
    rateBps: r.rateBps,
    validFrom: new Date(r.validFrom),
    validTo: r.validTo ? new Date(r.validTo) : null,
  }));

export class DbVatRateProvider implements VatRateProvider {
  private lastKnown: VatRateRow[] | null = null;

  constructor(
    private readonly db: Database,
    private readonly cache: Cache | null,
    private readonly ttlSeconds = 60,
  ) {}

  async rateFor(query: {
    country: Country;
    taxCategory: TaxCategory;
    at: Date;
  }): Promise<VatRateLookup> {
    const { rows, source } = await this.rows();
    const row = resolveVatRate(rows, query);
    if (!row) {
      throw new AppError(
        'SERVICE_UNAVAILABLE',
        `No VAT rate for ${query.country}/${query.taxCategory} at ${query.at.toISOString()}`,
      );
    }
    return { rateBps: row.rateBps, source };
  }

  async invalidate(): Promise<void> {
    await this.cache?.del(VAT_CACHE_KEY);
    this.lastKnown = null;
  }

  private async rows(): Promise<{ rows: VatRateRow[]; source: VatRateSource }> {
    const cached = await this.cache?.get(VAT_CACHE_KEY);
    if (cached) {
      const rows = fromStored(JSON.parse(cached) as StoredRow[]);
      this.lastKnown = rows;
      return { rows, source: 'database' };
    }
    try {
      const rows = (await this.db.select().from(vatRates).orderBy(asc(vatRates.id))).map((r) => ({
        country: r.country as Country,
        taxCategory: r.taxCategory as TaxCategory,
        rateBps: r.rateBps,
        validFrom: r.validFrom,
        validTo: r.validTo,
      }));
      this.lastKnown = rows;
      await this.cache?.set(VAT_CACHE_KEY, JSON.stringify(rows), this.ttlSeconds);
      return { rows, source: 'database' };
    } catch (error) {
      if (this.lastKnown) return { rows: this.lastKnown, source: 'last_known' };
      throw new AppError('SERVICE_UNAVAILABLE', 'VAT rates are unavailable', {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
