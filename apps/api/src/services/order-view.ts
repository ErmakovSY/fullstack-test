// Maps stored orders to the API shapes (Order, OrderSummary), with the last payment attempt, the
// latest customer and automatic refunds and the actions available in the current state.
import { availableActions } from '@fena/domain';
import {
  type Order,
  type OrderSummary,
  type PaymentAttempt,
  type ProductCategory,
  type Refund,
} from '@fena/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import { type Executor } from '../db/client.js';
import { orderLines, orders, paymentAttempts, refunds } from '../db/schema.js';

export type OrderRow = typeof orders.$inferSelect;
export type AttemptRow = typeof paymentAttempts.$inferSelect;
export type RefundRow = typeof refunds.$inferSelect;

export function attemptView(row: AttemptRow): PaymentAttempt {
  return {
    id: row.id,
    status: row.status as PaymentAttempt['status'],
    amountMinor: row.amount,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function refundView(row: RefundRow): Refund {
  return {
    id: row.id,
    status: row.status as Refund['status'],
    amountMinor: row.amount,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
  };
}

/** Actions for the UI. A zero-total order was paid by its coupon and has nothing to refund. */
export function actionsFor(order: OrderRow, now: Date): Order['availableActions'] {
  if (order.total === 0) return [];
  return availableActions(
    { paymentStatus: order.paymentStatus as Order['paymentStatus'], expiresAt: order.expiresAt },
    now,
  );
}

export async function loadOrderRow(exec: Executor, orderId: string): Promise<OrderRow | null> {
  const [row] = await exec.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  return row ?? null;
}

export async function orderView(exec: Executor, order: OrderRow, now: Date): Promise<Order> {
  const [lines, [attempt], [refund], [automaticRefund]] = await Promise.all([
    exec
      .select()
      .from(orderLines)
      .where(eq(orderLines.orderId, order.id))
      .orderBy(asc(orderLines.lineNo)),
    exec
      .select()
      .from(paymentAttempts)
      .where(eq(paymentAttempts.orderId, order.id))
      .orderBy(desc(paymentAttempts.createdAt), desc(paymentAttempts.id))
      .limit(1),
    exec
      .select()
      .from(refunds)
      .where(and(eq(refunds.orderId, order.id), eq(refunds.kind, 'customer')))
      .orderBy(desc(refunds.createdAt))
      .limit(1),
    exec
      .select()
      .from(refunds)
      .where(and(eq(refunds.orderId, order.id), eq(refunds.kind, 'automatic')))
      .orderBy(desc(refunds.createdAt))
      .limit(1),
  ]);
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    currency: order.currency as Order['currency'],
    deliveryCountry: order.deliveryCountry as Order['deliveryCountry'],
    orderStatus: order.orderStatus as Order['orderStatus'],
    paymentStatus: order.paymentStatus as Order['paymentStatus'],
    coupon:
      order.couponCode === null
        ? null
        : {
            code: order.couponCode,
            discountPercentage: order.couponDiscountPercentage ?? 0,
            category: order.couponCategory as ProductCategory,
          },
    lines: lines.map((line) => ({
      productId: line.productId,
      name: line.name,
      category: line.category as ProductCategory,
      quantity: line.quantity,
      unitNetMinor: line.unitNetMinor,
      lineNetMinor: line.lineNetMinor,
      discountMinor: line.discountMinor,
      discountedNetMinor: line.discountedNetMinor,
      taxCategory: line.taxCategory as Order['lines'][number]['taxCategory'],
      vatRateBps: line.vatRateBps,
      vatMinor: line.vatMinor,
      lineTotalMinor: line.lineTotalMinor,
    })),
    totals: {
      subtotalNetMinor: order.subtotalNet,
      discountTotalMinor: order.discountTotal,
      vatTotalMinor: order.vatTotal,
      totalMinor: order.total,
    },
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    lastPaymentAttempt: attempt ? attemptView(attempt) : null,
    refund: refund ? refundView(refund) : null,
    automaticRefund: automaticRefund ? refundView(automaticRefund) : null,
    availableActions: actionsFor(order, now),
  };
}

export function summaryView(order: OrderRow, itemCount: number): OrderSummary {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    currency: order.currency as OrderSummary['currency'],
    orderStatus: order.orderStatus as OrderSummary['orderStatus'],
    paymentStatus: order.paymentStatus as OrderSummary['paymentStatus'],
    totalMinor: order.total,
    itemCount,
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
  };
}
