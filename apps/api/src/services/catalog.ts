// Catalogue read path (tab 4, section 6): the raw catalogue (both prices, stock, tax category)
// is cached in redis-cache with a jittered TTL and a single-flight lock, so one request refills
// an expired key. Redis failures fall back to Postgres. Responses carry no customer data. Prices
// and stock used for orders never come from here.
import {
  grossFromNet,
  productAvailability,
  resolveUnitPrice,
  stockLevel,
  taxCategoryOrDefault,
} from '@fena/domain';
import {
  type Country,
  type Currency,
  type Product,
  type ProductCategory,
  type TaxCategory,
} from '@fena/shared';
import { asc, eq } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { productTaxCategories, products } from '../db/schema.js';
import { AppError } from '../errors.js';
import { type Cache } from '../infra/cache.js';
import { type VatRateProvider } from './vat.js';

export const CATALOG_LIST_KEY = 'catalog:v1:list';
const CATALOG_LOCK_KEY = 'catalog:v1:lock';

export interface CatalogRow {
  id: string;
  name: string;
  shortDescription: string;
  category: ProductCategory;
  inStock: number;
  stockReserved: number;
  allowSellingWhenOutOfStock: boolean;
  priceGbpMinor: number | null;
  priceEurMinor: number | null;
  taxCategory: TaxCategory;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class CatalogService {
  /** Database reads of the catalogue (tests assert cache hits with it). */
  dbReads = 0;

  constructor(
    private readonly db: Database,
    private readonly cache: Cache | null,
    private readonly vat: VatRateProvider,
    private readonly ttlSeconds: number,
  ) {}

  private async readDb(): Promise<CatalogRow[]> {
    this.dbReads += 1;
    const rows = await this.db
      .select({ product: products, taxCategory: productTaxCategories.taxCategory })
      .from(products)
      .leftJoin(productTaxCategories, eq(productTaxCategories.productId, products.id))
      .orderBy(asc(products.name), asc(products.id));
    return rows.map(({ product: p, taxCategory }) => ({
      id: p.id,
      name: p.name,
      shortDescription: p.shortDescription,
      category: p.category as ProductCategory,
      inStock: p.inStock,
      stockReserved: p.stockReserved,
      allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
      priceGbpMinor: p.priceGbpMinor,
      priceEurMinor: p.priceEurMinor,
      taxCategory: taxCategoryOrDefault(taxCategory as TaxCategory | null),
    }));
  }

  /** TTL with ±25% jitter so keys written together do not expire together. */
  private ttl(): number {
    return this.ttlSeconds * (0.75 + Math.random() * 0.5);
  }

  async rows(): Promise<CatalogRow[]> {
    if (!this.cache) return this.readDb();
    const cached = await this.cache.get(CATALOG_LIST_KEY);
    if (cached) return JSON.parse(cached) as CatalogRow[];

    if (await this.cache.acquire(CATALOG_LOCK_KEY, 5_000)) {
      try {
        const rows = await this.readDb();
        await this.cache.set(CATALOG_LIST_KEY, JSON.stringify(rows), this.ttl());
        return rows;
      } finally {
        await this.cache.del(CATALOG_LOCK_KEY);
      }
    }
    // Someone else is refilling: wait briefly for their result, then read the database.
    for (let i = 0; i < 10; i += 1) {
      await sleep(50);
      const filled = await this.cache.get(CATALOG_LIST_KEY);
      if (filled) return JSON.parse(filled) as CatalogRow[];
    }
    return this.readDb();
  }

  async list(currency: Currency, country: Country, now: Date): Promise<Product[]> {
    const rows = await this.rows();
    return Promise.all(rows.map((row) => this.view(row, currency, country, now)));
  }

  async get(id: string, currency: Currency, country: Country, now: Date): Promise<Product> {
    const row = (await this.rows()).find((r) => r.id === id);
    if (!row) throw new AppError('PRODUCT_NOT_FOUND', `Unknown product ${id}`);
    return this.view(row, currency, country, now);
  }

  private async view(
    row: CatalogRow,
    currency: Currency,
    country: Country,
    now: Date,
  ): Promise<Product> {
    const unitNetMinor = resolveUnitPrice(
      { gbpMinor: row.priceGbpMinor, eurMinor: row.priceEurMinor },
      currency,
    );
    const { rateBps } = await this.vat.rateFor({ country, taxCategory: row.taxCategory, at: now });
    const stock = {
      inStock: row.inStock,
      stockReserved: row.stockReserved,
      allowSellingWhenOutOfStock: row.allowSellingWhenOutOfStock,
    };
    const availability = productAvailability(unitNetMinor, stock);
    return {
      id: row.id,
      name: row.name,
      shortDescription: row.shortDescription,
      category: row.category,
      taxCategory: row.taxCategory,
      unitNetMinor,
      vatRateBps: rateBps,
      unitGrossEstimateMinor: unitNetMinor === null ? null : grossFromNet(unitNetMinor, rateBps),
      stockLevel: stockLevel(stock),
      purchasable: availability.purchasable,
      unavailableReason: availability.unavailableReason,
    };
  }
}
