// Customers module boundary: lookup by exact email, the customer's coupons with their usage,
// and counter updates (only through this module).
import {
  type CouponRules,
  type CouponUsage,
  checkCouponAvailability,
  couponUsesRemaining,
} from '@fena/domain';
import { type Coupon, type CustomerLookupResponse, type ProductCategory } from '@fena/shared';
import { and, eq, sql } from 'drizzle-orm';
import { type Executor } from '../db/client.js';
import { coupons, customers } from '../db/schema.js';

export type CustomerRow = typeof customers.$inferSelect;
export type CouponRow = typeof coupons.$inferSelect;

/** Exact, case-sensitive match: a different letter case is an unknown customer. */
export async function findCustomerByEmail(
  exec: Executor,
  email: string,
): Promise<CustomerRow | null> {
  const [row] = await exec.select().from(customers).where(eq(customers.email, email)).limit(1);
  return row ?? null;
}

/** Uses that count against maxUses (reserved or redeemed) and how many of them are redeemed. */
export type CouponWithUsage = CouponRow & Required<CouponUsage>;

const usedCount = sql<number>`(SELECT count(*)::int FROM coupon_redemptions r
  WHERE r.coupon_id = ${coupons.id} AND r.status IN ('reserved', 'redeemed'))`;
const redeemedCount = sql<number>`(SELECT count(*)::int FROM coupon_redemptions r
  WHERE r.coupon_id = ${coupons.id} AND r.status = 'redeemed')`;

export async function loadCustomerCoupons(
  exec: Executor,
  customerId: string,
): Promise<CouponWithUsage[]> {
  return exec
    .select({ coupon: coupons, used: usedCount, redeemed: redeemedCount })
    .from(coupons)
    .where(eq(coupons.customerId, customerId))
    .orderBy(coupons.code)
    .then((rows) =>
      rows.map((r) => ({ ...r.coupon, used: Number(r.used), redeemed: Number(r.redeemed) })),
    );
}

/** The customer's coupon with this code, optionally locked for the order transaction. */
export async function findCustomerCoupon(
  exec: Executor,
  customerId: string,
  code: string,
  lock: boolean,
): Promise<CouponWithUsage | null> {
  const query = exec
    .select()
    .from(coupons)
    .where(and(eq(coupons.customerId, customerId), eq(coupons.code, code)))
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  if (!row) return null;
  // Counted after the row lock, so two orders cannot both see the last use as free.
  const result = await exec.execute<{ used: number; redeemed: number }>(
    sql`SELECT count(*)::int AS used, count(*) FILTER (WHERE status = 'redeemed')::int AS redeemed
      FROM coupon_redemptions WHERE coupon_id = ${row.id} AND status IN ('reserved', 'redeemed')`,
  );
  return { ...row, used: result.rows[0]?.used ?? 0, redeemed: result.rows[0]?.redeemed ?? 0 };
}

export function toCouponRules(row: CouponRow): CouponRules {
  return {
    code: row.code,
    discountPercentage: row.discountPercentage,
    category: row.category as ProductCategory,
    expired: row.expired,
    maxUses: row.maxUses,
    minSubtotalMinor: row.minSubtotalMinor,
    maxDiscountMinor: row.maxDiscountMinor,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
  };
}

export function toCouponView(row: CouponWithUsage, now: Date): Coupon {
  const rules = toCouponRules(row);
  const usage = { used: row.used, redeemed: row.redeemed };
  return {
    code: row.code,
    discountPercentage: row.discountPercentage,
    category: rules.category,
    expired: row.expired,
    validFrom: row.validFrom?.toISOString() ?? null,
    validUntil: row.validUntil?.toISOString() ?? null,
    minSubtotalMinor: row.minSubtotalMinor,
    maxDiscountMinor: row.maxDiscountMinor,
    maxUses: row.maxUses,
    usesRemaining: couponUsesRemaining(rules, usage),
    unavailableReason: checkCouponAvailability(rules, usage, now),
  };
}

export async function lookupCustomer(
  exec: Executor,
  customer: CustomerRow,
  now: Date,
): Promise<CustomerLookupResponse> {
  const rows = await loadCustomerCoupons(exec, customer.id);
  return {
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      deliveryCountry:
        customer.deliveryCountry as CustomerLookupResponse['customer']['deliveryCountry'],
      orderCurrency: customer.orderCurrency as CustomerLookupResponse['customer']['orderCurrency'],
    },
    coupons: rows.map((row) => toCouponView(row, now)),
  };
}

/** Counter changes from the side-effects table; completed orders never go below zero. */
export async function applyCounterDelta(
  exec: Executor,
  customerId: string,
  delta: { completedOrders: number; abandonedOrders: number },
): Promise<void> {
  if (delta.completedOrders === 0 && delta.abandonedOrders === 0) return;
  await exec.execute(sql`
    UPDATE customers SET
      completed_orders_count = GREATEST(0, completed_orders_count + ${delta.completedOrders}),
      abandoned_orders_count = GREATEST(0, abandoned_orders_count + ${delta.abandonedOrders}),
      updated_at = now()
    WHERE id = ${customerId}`);
}
