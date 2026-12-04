// Orders module (tab 4, section 7): create (idempotent, price-checked, stock and coupon reserved
// in a fixed lock order), list and detail (ownership check, expiry on read).
import { createHash } from 'node:crypto';
import { formatOrderNumber } from '@fena/domain';
import {
  type CreateOrderRequest,
  type Order,
  type OrderListResponse,
  type OrderPreviewResponse,
} from '@fena/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { type Database, UNIQUE_VIOLATION, pgConstraint, pgErrorCode } from '../db/client.js';
import { couponRedemptions, orderLines, orders } from '../db/schema.js';
import { AppError } from '../errors.js';
import { type JobQueue } from '../infra/queue.js';
import { type CustomerRow, findCustomerByEmail } from './customers.js';
import { expireIfOverdue } from './expiry.js';
import { applyOrderEvent } from './order-effects.js';
import { type OrderRow, loadOrderRow, orderView, summaryView } from './order-view.js';
import { buildPreview, loadBasket, loadRequestedCoupon, priceWith } from './pricing.js';
import { type VatRateProvider } from './vat.js';

export interface OrdersDeps {
  db: Database;
  vat: VatRateProvider;
  queue: JobQueue;
  orderExpiryMs: number;
  log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void };
}

/** Stable JSON (sorted keys), so the same request always hashes the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export const requestHash = (body: unknown) =>
  createHash('sha256').update(canonical(body)).digest('hex');

async function requireCustomer(db: Database, email: string): Promise<CustomerRow> {
  const customer = await findCustomerByEmail(db, email);
  if (!customer) throw new AppError('CUSTOMER_NOT_FOUND', 'No customer with this email');
  return customer;
}

export async function previewOrder(
  deps: OrdersDeps,
  body: { email: string } & Parameters<typeof buildPreview>[3],
  now: Date,
): Promise<OrderPreviewResponse> {
  const customer = await requireCustomer(deps.db, body.email);
  return buildPreview(deps.db, deps.vat, customer, body, now);
}

/** An earlier order with this key: the same order for the same body, 409 otherwise. */
async function replay(
  deps: OrdersDeps,
  key: string,
  hash: string,
  now: Date,
): Promise<Order | null> {
  const [existing] = await deps.db
    .select()
    .from(orders)
    .where(eq(orders.idempotencyKey, key))
    .limit(1);
  if (!existing) return null;
  if (existing.requestHash !== hash) {
    throw new AppError(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was used for a different order',
    );
  }
  return orderView(deps.db, existing, now);
}

class PriceChanged extends Error {}

export async function createOrder(
  deps: OrdersDeps,
  idempotencyKey: string,
  body: CreateOrderRequest,
  now: Date,
): Promise<{ status: 200 | 201; order: Order }> {
  const hash = requestHash(body);
  const previous = await replay(deps, idempotencyKey, hash, now);
  if (previous) return { status: 200, order: previous };

  const customer = await requireCustomer(deps.db, body.email);
  let created: OrderRow;
  try {
    created = await deps.db.transaction(async (tx) => {
      const basket = await loadBasket(tx, deps.vat, customer, body, now);
      // Lock order: coupon row first, then product rows in ascending id order.
      const coupon = await loadRequestedCoupon(tx, customer, body.couponCode, true);
      const priced = priceWith(basket, coupon, now);
      if (!priced.ok) {
        throw AppError.detailed('COUPON_REJECTED', 'The coupon cannot be applied to this order', {
          couponCode: priced.couponCode,
          reason: priced.reason,
        });
      }
      if (priced.totals.totalMinor !== body.expectedTotal) throw new PriceChanged();

      const byProduct = [...priced.lines].sort((a, b) =>
        a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
      );
      for (const line of byProduct) {
        const reserved = await tx.execute(sql`
          UPDATE products SET stock_reserved = stock_reserved + ${line.quantity}, updated_at = now()
          WHERE id = ${line.productId}
            AND (allow_selling_when_out_of_stock OR in_stock - stock_reserved >= ${line.quantity})`);
        if (reserved.rowCount === 0) {
          throw AppError.detailed('OUT_OF_STOCK', 'Not enough stock for this order', {
            productIds: [line.productId],
          });
        }
      }

      const seq = await tx.execute<{ n: string }>(
        sql`SELECT nextval('order_number_seq')::text AS n`,
      );
      const [order] = await tx
        .insert(orders)
        .values({
          orderNumber: formatOrderNumber(Number(seq.rows[0]?.n)),
          customerId: customer.id,
          email: customer.email,
          currency: basket.currency,
          deliveryCountry: basket.deliveryCountry,
          couponId: coupon?.row?.id ?? null,
          couponCode: coupon?.row ? coupon.code : null,
          couponDiscountPercentage: coupon?.row?.discountPercentage ?? null,
          couponCategory: coupon?.row?.category ?? null,
          subtotalNet: priced.totals.subtotalNetMinor,
          discountTotal: priced.totals.discountTotalMinor,
          vatTotal: priced.totals.vatTotalMinor,
          total: priced.totals.totalMinor,
          orderStatus: 'open',
          paymentStatus: 'pending',
          createdAt: sql`now()`,
          expiresAt: sql`now() + ${deps.orderExpiryMs} * interval '1 millisecond'`,
          idempotencyKey,
          requestHash: hash,
        })
        .returning();
      if (!order) throw new Error('order insert returned nothing');

      await tx.insert(orderLines).values(
        priced.lines.map((line, index) => ({
          orderId: order.id,
          lineNo: index + 1,
          productId: line.productId,
          name: line.name,
          category: line.category,
          unitNetMinor: line.unitNetMinor,
          quantity: line.quantity,
          lineNetMinor: line.lineNetMinor,
          discountMinor: line.discountMinor,
          discountedNetMinor: line.discountedNetMinor,
          vatRateBps: line.vatRateBps,
          vatMinor: line.vatMinor,
          lineTotalMinor: line.lineTotalMinor,
          taxCategory: line.taxCategory,
          vatRateSource: line.vatRateSource,
        })),
      );
      if (coupon?.row) {
        await tx
          .insert(couponRedemptions)
          .values({ orderId: order.id, couponId: coupon.row.id, status: 'reserved' });
      }

      // A zero-total order (100% coupon) is paid by its coupon: confirmed now, with the same side
      // effects as a successful payment, and no checkout or expiry.
      if (order.total === 0) {
        await applyOrderEvent(
          tx,
          { id: order.id, customerId: customer.id, couponId: order.couponId },
          'paymentSucceeded',
          { outboxPayload: { orderNumber: order.orderNumber, zeroTotal: true } },
        );
        return (await loadOrderRow(tx, order.id)) ?? order;
      }
      return order;
    });
  } catch (error) {
    if (error instanceof PriceChanged) {
      const preview = await buildPreview(deps.db, deps.vat, customer, body, now);
      throw AppError.detailed('PRICE_CHANGED', 'The total changed since the preview', { preview });
    }
    // A concurrent request with the same key won the race: answer with its order.
    if (
      pgErrorCode(error) === UNIQUE_VIOLATION &&
      pgConstraint(error) === 'orders_idempotency_key_key'
    ) {
      const raced = await replay(deps, idempotencyKey, hash, now);
      if (raced) return { status: 200, order: raced };
    }
    throw error;
  }

  if (created.paymentStatus === 'pending') {
    // After commit. If this fails the order is still safe: the sweeper expires it.
    const delay = created.expiresAt.getTime() - Date.now();
    await deps.queue.expireOrder(created.id, delay).catch((error: unknown) => {
      deps.log?.warn({ orderId: created.id, err: String(error) }, 'could not queue the expiry job');
    });
  }
  return { status: 201, order: await orderView(deps.db, created, now) };
}

/** The order, if it belongs to the customer with this email; expired first if overdue. */
export async function findOwnedOrder(
  deps: OrdersDeps,
  email: string,
  orderId: string,
  now: Date,
): Promise<OrderRow> {
  const customer = await findCustomerByEmail(deps.db, email);
  const order = customer ? await loadOrderRow(deps.db, orderId) : null;
  if (!customer || !order || order.customerId !== customer.id) {
    throw new AppError('ORDER_NOT_FOUND', 'Order not found');
  }
  if (await expireIfOverdue(deps.db, deps.queue, order, now, deps.log)) {
    return (await loadOrderRow(deps.db, orderId)) ?? order;
  }
  return order;
}

export async function getOrder(
  deps: OrdersDeps,
  email: string,
  orderId: string,
  now: Date,
): Promise<Order> {
  return orderView(deps.db, await findOwnedOrder(deps, email, orderId, now), now);
}

/**
 * Opaque cursor: the last order id of the page. Compared as (created_at, id) in SQL, so the
 * microsecond timestamps never pass through JavaScript dates.
 */
const encodeCursor = (row: OrderRow) => Buffer.from(row.id).toString('base64url');

function decodeCursor(cursor: string): string {
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  if (/^[0-9a-f-]{36}$/i.test(id)) return id;
  throw AppError.detailed('VALIDATION_ERROR', 'Invalid cursor', {
    issues: [{ path: ['query', 'cursor'], message: 'Invalid cursor' }],
  });
}

export async function listOrders(
  deps: OrdersDeps,
  email: string,
  query: { cursor?: string | undefined; limit: number },
  now: Date,
): Promise<OrderListResponse> {
  const customer = await requireCustomer(deps.db, email);
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const after = cursor
    ? sql`(${orders.createdAt}, ${orders.id}) < (SELECT o.created_at, o.id FROM orders o WHERE o.id = ${cursor})`
    : undefined;
  const fetch = () =>
    deps.db
      .select()
      .from(orders)
      .where(and(eq(orders.customerId, customer.id), after))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(query.limit + 1);
  let rows = await fetch();
  // Never show an overdue order as pending, even if the jobs are behind.
  let changed = false;
  for (const row of rows.slice(0, query.limit)) {
    changed = (await expireIfOverdue(deps.db, deps.queue, row, now, deps.log)) || changed;
  }
  if (changed) rows = await fetch();

  const page = rows.slice(0, query.limit);
  const counts = page.length
    ? await deps.db
        .select({
          orderId: orderLines.orderId,
          items: sql<number>`sum(${orderLines.quantity})::int`,
        })
        .from(orderLines)
        .where(
          inArray(
            orderLines.orderId,
            page.map((r) => r.id),
          ),
        )
        .groupBy(orderLines.orderId)
    : [];
  const itemCount = new Map(counts.map((c) => [c.orderId, Number(c.items)]));
  const last = page.at(-1);
  return {
    items: page.map((row) => summaryView(row, itemCount.get(row.id) ?? 0)),
    nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
  };
}
