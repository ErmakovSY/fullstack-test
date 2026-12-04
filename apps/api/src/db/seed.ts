// Idempotent import of the provided customer and product data (in its original shape), the
// standard VAT rates and, in development and tests, the edge-case fixtures. See infra/seed/README.md.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Database, type Executor } from './client.js';
import { seedDir } from './paths.js';
import { coupons, customers, productTaxCategories, products, vatRates } from './schema.js';

const Category = z.enum(['furniture', 'electronics']).nullable();
const isoDate = z.iso.datetime({ offset: true });

/** The brief's DiscountCoupon, plus the optional rules the extended schema supports. */
const ProvidedCoupon = z.looseObject({
  code: z.string().min(1),
  expired: z.boolean(),
  discountPercentage: z.number(),
  category: Category,
  maxUses: z.number().int().min(1).optional(),
  minSubtotalMinor: z.number().int().min(0).nullable().optional(),
  maxDiscountMinor: z.number().int().min(1).nullable().optional(),
  validFrom: isoDate.nullable().optional(),
  validUntil: isoDate.nullable().optional(),
});

/** The brief's customer structure (section 6.1). */
export const ProvidedCustomerSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  email: z.string().min(3),
  deliveryCountry: z.enum(['GB', 'IE']),
  orderCurrency: z.enum(['GBP', 'EUR']),
  completedOrdersCount: z.number().int().min(0),
  abandonedOrdersCount: z.number().int().min(0),
  discountCoupons: z.array(ProvidedCoupon),
});
export type ProvidedCustomer = z.infer<typeof ProvidedCustomerSchema>;

/** The brief's product structure (section 6.2), plus an optional tax category for fixtures. */
export const ProvidedProductSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  shortDescription: z.string(),
  inStock: z.number().int(),
  allowSellingWhenOutOfStock: z.boolean(),
  category: Category,
  priceList: z.looseObject({
    gbpMinor: z.number().int().min(0).nullable().optional(),
    eurMinor: z.number().int().min(0).nullable().optional(),
  }),
  taxCategory: z.enum(['standard', 'reduced', 'zero']).optional(),
});
export type ProvidedProduct = z.infer<typeof ProvidedProductSchema>;

export const VatRateSeedSchema = z.object({
  country: z.enum(['GB', 'IE']),
  taxCategory: z.enum(['standard', 'reduced', 'zero']),
  rateBps: z.number().int().min(0).max(10_000),
  validFrom: isoDate,
  validTo: isoDate.nullable(),
});

const FixturesSchema = z.looseObject({
  customers: z.array(ProvidedCustomerSchema),
  products: z.array(ProvidedProductSchema),
  vatRates: z.array(VatRateSeedSchema),
});

export interface SeedData {
  customers: ProvidedCustomer[];
  products: ProvidedProduct[];
  vatRates: z.infer<typeof VatRateSeedSchema>[];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Provided data + VAT rates, plus the fixtures when asked. */
export function loadSeedData(options: { fixtures: boolean; dir?: string }): SeedData {
  const dir = options.dir ?? seedDir();
  const data: SeedData = {
    customers: z.array(ProvidedCustomerSchema).parse(readJson(join(dir, 'data/customers.json'))),
    products: z.array(ProvidedProductSchema).parse(readJson(join(dir, 'data/products.json'))),
    vatRates: z.array(VatRateSeedSchema).parse(readJson(join(dir, 'vat-rates.json'))),
  };
  if (options.fixtures) {
    const fixtures = FixturesSchema.parse(readJson(join(dir, 'fixtures.json')));
    data.customers.push(...fixtures.customers);
    data.products.push(...fixtures.products);
    data.vatRates.push(...fixtures.vatRates);
  }
  return data;
}

export function fixturesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SEED_FIXTURES !== undefined) return ['1', 'true', 'yes'].includes(env.SEED_FIXTURES);
  return env.NODE_ENV !== 'production';
}

const toDate = (value: string | null | undefined) => (value ? new Date(value) : null);

/**
 * Upserts everything in one transaction. `reset` (tests) overwrites live state too (stock,
 * counters); a normal re-run keeps it.
 */
export async function importSeedData(
  db: Database,
  data: SeedData,
  options: { reset?: boolean } = {},
): Promise<{ customers: number; products: number; coupons: number; vatRates: number }> {
  return db.transaction(async (tx) => {
    let couponCount = 0;
    for (const c of data.customers) {
      await tx
        .insert(customers)
        .values({
          id: c.id,
          name: c.name,
          email: c.email,
          deliveryCountry: c.deliveryCountry,
          orderCurrency: c.orderCurrency,
          completedOrdersCount: c.completedOrdersCount,
          abandonedOrdersCount: c.abandonedOrdersCount,
        })
        .onConflictDoUpdate({
          target: customers.id,
          set: {
            name: c.name,
            email: c.email,
            deliveryCountry: c.deliveryCountry,
            orderCurrency: c.orderCurrency,
            updatedAt: sql`now()`,
            ...(options.reset
              ? {
                  completedOrdersCount: c.completedOrdersCount,
                  abandonedOrdersCount: c.abandonedOrdersCount,
                }
              : {}),
          },
        });
      for (const coupon of c.discountCoupons) {
        const values = {
          customerId: c.id,
          code: coupon.code,
          expired: coupon.expired,
          discountPercentage: coupon.discountPercentage,
          category: coupon.category,
          maxUses: coupon.maxUses ?? 1,
          minSubtotalMinor: coupon.minSubtotalMinor ?? null,
          maxDiscountMinor: coupon.maxDiscountMinor ?? null,
          validFrom: toDate(coupon.validFrom),
          validUntil: toDate(coupon.validUntil),
        };
        await tx
          .insert(coupons)
          .values(values)
          .onConflictDoUpdate({ target: [coupons.customerId, coupons.code], set: values });
        couponCount += 1;
      }
    }

    for (const p of data.products) {
      const descriptive = {
        name: p.name,
        shortDescription: p.shortDescription,
        allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
        category: p.category,
        priceGbpMinor: p.priceList.gbpMinor ?? null,
        priceEurMinor: p.priceList.eurMinor ?? null,
      };
      await tx
        .insert(products)
        .values({ id: p.id, inStock: p.inStock, ...descriptive })
        .onConflictDoUpdate({
          target: products.id,
          set: {
            ...descriptive,
            updatedAt: sql`now()`,
            ...(options.reset ? { inStock: p.inStock, stockReserved: 0 } : {}),
          },
        });
      if (p.taxCategory) {
        await tx
          .insert(productTaxCategories)
          .values({ productId: p.id, taxCategory: p.taxCategory })
          .onConflictDoUpdate({
            target: productTaxCategories.productId,
            set: { taxCategory: p.taxCategory },
          });
      }
    }

    for (const rate of data.vatRates) {
      const values = {
        country: rate.country,
        taxCategory: rate.taxCategory,
        rateBps: rate.rateBps,
        validFrom: new Date(rate.validFrom),
        validTo: toDate(rate.validTo),
      };
      await tx
        .insert(vatRates)
        .values(values)
        .onConflictDoUpdate({
          target: [vatRates.country, vatRates.taxCategory, vatRates.validFrom],
          set: { rateBps: values.rateBps, validTo: values.validTo },
        });
    }

    return {
      customers: data.customers.length,
      products: data.products.length,
      coupons: couponCount,
      vatRates: data.vatRates.length,
    };
  });
}

/** Tables written by the Orders module, emptied by `resetDatabase`. */
const ORDER_TABLES = [
  'webhook_events',
  'notifications',
  'outbox_events',
  'coupon_redemptions',
  'refunds',
  'payment_attempts',
  'order_lines',
  'orders',
];

/** Tests: empty every table and load provided data + fixtures from scratch. */
export async function resetDatabase(db: Database, data: SeedData): Promise<void> {
  await db.execute(
    sql.raw(
      `TRUNCATE ${[...ORDER_TABLES, 'coupons', 'product_tax_categories', 'vat_rates', 'products', 'customers'].join(', ')} RESTART IDENTITY CASCADE`,
    ),
  );
  await importSeedData(db, data, { reset: true });
}

export async function countRows(db: Executor, table: string): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql.raw(`SELECT count(*)::int AS n FROM ${table}`),
  );
  return result.rows[0]?.n ?? 0;
}
