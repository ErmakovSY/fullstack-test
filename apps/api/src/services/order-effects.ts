// Applies one row of the side-effects table (tab 2, section 5; ORDER_EVENT_EFFECTS in
// @fena/domain) inside the caller's transaction: the conditional status update, stock, coupon
// redemption, customer counters and the outbox event. Zero rows on the status update means an
// invalid transition or a lost race, and nothing else is changed.
import {
  type OrderEvent,
  ORDER_EVENT_EFFECTS,
  couponRedemptionChange,
  orderStatusFor,
  stockDeltas,
} from '@fena/domain';
import { type SQL, sql } from 'drizzle-orm';
import { type Transaction } from '../db/client.js';
import { applyCounterDelta } from './customers.js';

export interface OrderRef {
  id: string;
  customerId: string;
  couponId: string | null;
}

export interface OrderLineQty {
  productId: string;
  quantity: number;
}

export async function orderLinesForStock(
  tx: Transaction,
  orderId: string,
): Promise<OrderLineQty[]> {
  const result = await tx.execute<{ product_id: string; quantity: number }>(
    sql`SELECT product_id, quantity FROM order_lines WHERE order_id = ${orderId} ORDER BY product_id`,
  );
  return result.rows.map((r) => ({ productId: r.product_id, quantity: r.quantity }));
}

/**
 * Stock changes for every line, in ascending product id order (the fixed lock order that keeps
 * concurrent transactions from deadlocking).
 */
export async function applyStock(
  tx: Transaction,
  lines: OrderLineQty[],
  event: OrderEvent,
): Promise<void> {
  const sorted = [...lines].sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  );
  for (const line of sorted) {
    const { inStockDelta, reservedDelta } = stockDeltas(event, line.quantity);
    if (inStockDelta === 0 && reservedDelta === 0) continue;
    await tx.execute(sql`
      UPDATE products SET in_stock = in_stock + ${inStockDelta},
        stock_reserved = stock_reserved + ${reservedDelta}, updated_at = now()
      WHERE id = ${line.productId}`);
  }
}

/**
 * Applies `event` to the order. Returns false (and changes nothing) when the order is not in one
 * of the event's `from` statuses, or `extraCondition` does not hold.
 */
export async function applyOrderEvent(
  tx: Transaction,
  order: OrderRef,
  event: OrderEvent,
  options: { extraCondition?: SQL; outboxPayload?: Record<string, unknown> } = {},
): Promise<boolean> {
  const effect = ORDER_EVENT_EFFECTS[event];
  if (effect.to !== null && effect.from !== null) {
    const from = sql.join(
      effect.from.map((s) => sql`${s}`),
      sql`, `,
    );
    const result = await tx.execute(sql`
      UPDATE orders SET payment_status = ${effect.to}, order_status = ${orderStatusFor(effect.to)},
        paid_at = CASE WHEN ${effect.to} = 'paid' THEN coalesce(paid_at, now()) ELSE paid_at END
      WHERE id = ${order.id} AND payment_status IN (${from})
        ${options.extraCondition ? sql`AND ${options.extraCondition}` : sql``}`);
    if (result.rowCount === 0) return false;
  }

  await applyStock(tx, await orderLinesForStock(tx, order.id), event);

  const coupon = couponRedemptionChange(event);
  if (coupon && order.couponId && coupon.from !== null) {
    const from = sql.join(
      coupon.from.map((s) => sql`${s}`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE coupon_redemptions SET status = ${coupon.to}, updated_at = now()
      WHERE order_id = ${order.id} AND status IN (${from})`);
  }

  await applyCounterDelta(tx, order.customerId, effect.counters);

  if (effect.outboxEvent) {
    await tx.execute(sql`
      INSERT INTO outbox_events (type, payload)
      VALUES (${effect.outboxEvent}, ${JSON.stringify({ orderId: order.id, ...options.outboxPayload })}::jsonb)`);
  }
  return true;
}
