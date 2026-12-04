// Refunds module (tab 4, section 11): request a full refund of a paid order. One transaction:
// paid → refund_pending and a `customer` refund for the paid attempt; the provider call happens
// in the refund worker. A repeated request returns the active refund.
import { type RefundResponse } from '@fena/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { UNIQUE_VIOLATION, pgErrorCode } from '../db/client.js';
import { refunds } from '../db/schema.js';
import { AppError } from '../errors.js';
import { applyOrderEvent } from './order-effects.js';
import { type OrdersDeps, findOwnedOrder } from './orders.js';
import {
  type OrderRow,
  type RefundRow,
  loadOrderRow,
  orderView,
  refundView,
} from './order-view.js';

async function respond(
  deps: OrdersDeps,
  orderId: string,
  refund: RefundRow,
  now: Date,
): Promise<RefundResponse> {
  const order = await loadOrderRow(deps.db, orderId);
  if (!order) throw new AppError('ORDER_NOT_FOUND', 'Order not found');
  return { refund: refundView(refund), order: await orderView(deps.db, order, now) };
}

async function activeCustomerRefund(deps: OrdersDeps, orderId: string): Promise<RefundRow | null> {
  const [row] = await deps.db
    .select()
    .from(refunds)
    .where(
      and(
        eq(refunds.orderId, orderId),
        eq(refunds.kind, 'customer'),
        inArray(refunds.status, ['pending', 'succeeded']),
      ),
    )
    .orderBy(desc(refunds.createdAt))
    .limit(1);
  return row ?? null;
}

export async function requestRefund(
  deps: OrdersDeps,
  input: { email: string; orderId: string; idempotencyKey: string },
  now: Date,
): Promise<RefundResponse> {
  const order: OrderRow = await findOwnedOrder(deps, input.email, input.orderId, now);

  const [replayed] = await deps.db
    .select()
    .from(refunds)
    .where(eq(refunds.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (replayed) {
    if (replayed.orderId !== order.id) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was used for another order',
      );
    }
    return respond(deps, order.id, replayed, now);
  }

  if (order.paymentStatus === 'refund_pending' || order.paymentStatus === 'refunded') {
    const active = await activeCustomerRefund(deps, order.id);
    if (active) return respond(deps, order.id, active, now);
  }
  const state = { orderStatus: order.orderStatus, paymentStatus: order.paymentStatus } as never;
  if (order.paymentStatus !== 'paid' || order.total === 0) {
    throw AppError.detailed('REFUND_NOT_ALLOWED', 'Only a paid order can be refunded', state);
  }

  let created: RefundRow | null;
  try {
    created = await deps.db.transaction(async (tx) => {
      const moved = await applyOrderEvent(
        tx,
        { id: order.id, customerId: order.customerId, couponId: order.couponId },
        'refundRequested',
      );
      if (!moved) return null; // a concurrent request moved it first
      const attempt = await tx.execute<{ id: string; amount: number }>(sql`
        SELECT id, amount FROM payment_attempts
        WHERE order_id = ${order.id} AND status = 'succeeded' AND NOT needs_refund
        ORDER BY updated_at DESC LIMIT 1`);
      const paid = attempt.rows[0];
      if (!paid) throw new Error(`paid order ${order.id} has no succeeded payment attempt`);
      const [refund] = await tx
        .insert(refunds)
        .values({
          orderId: order.id,
          paymentAttemptId: paid.id,
          kind: 'customer',
          amount: paid.amount,
          status: 'pending',
          idempotencyKey: input.idempotencyKey,
        })
        .returning();
      return refund ?? null;
    });
  } catch (error) {
    if (pgErrorCode(error) !== UNIQUE_VIOLATION) throw error;
    created = null;
  }
  if (!created) {
    const active = await activeCustomerRefund(deps, order.id);
    if (active) return respond(deps, order.id, active, now);
    const latest = await loadOrderRow(deps.db, order.id);
    throw AppError.detailed('REFUND_NOT_ALLOWED', 'Only a paid order can be refunded', {
      orderStatus: latest?.orderStatus ?? order.orderStatus,
      paymentStatus: latest?.paymentStatus ?? order.paymentStatus,
    } as never);
  }
  await deps.queue.processRefund(created.id).catch((error: unknown) => {
    deps.log?.warn(
      { refundId: created.id, err: String(error) },
      'could not queue the refund; the reconciler retries it',
    );
  });
  return respond(deps, order.id, created, now);
}
