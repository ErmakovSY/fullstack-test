// Applies provider results to our state, in the caller's transaction. Shared by the webhook
// handler and the reconciler, so a lost webhook is recovered exactly the same way.
import { decidePaymentSucceeded, decideRefundFailed, decideRefundSucceeded } from '@fena/domain';
import { type PaymentStatus, type RefundKind } from '@fena/shared';
import { sql } from 'drizzle-orm';
import { type Transaction } from '../db/client.js';
import { applyOrderEvent } from './order-effects.js';

export interface IntentSnapshot {
  id: string;
  status: 'requires_payment_method' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  metadata: Record<string, unknown>;
  lastPaymentError: { code: string } | null;
}

export interface RefundSnapshot {
  id: string;
  status: 'pending' | 'succeeded' | 'failed';
  failureReason: string | null;
}

/** Work to queue after the transaction commits. */
export interface FollowUp {
  refundIds: string[];
}

type AttemptLockRow = {
  id: string;
  order_id: string;
  status: string;
  amount: number;
};

async function lockAttempt(
  tx: Transaction,
  intent: IntentSnapshot,
): Promise<AttemptLockRow | null> {
  const byIntent = await tx.execute<AttemptLockRow>(
    sql`SELECT id, order_id, status, amount FROM payment_attempts WHERE provider_intent_id = ${intent.id} FOR UPDATE`,
  );
  if (byIntent.rows[0]) return byIntent.rows[0];
  const attemptId = intent.metadata.attempt_id;
  if (typeof attemptId !== 'string' || !/^[0-9a-f-]{36}$/i.test(attemptId)) return null;
  const byMetadata = await tx.execute<AttemptLockRow>(
    sql`SELECT id, order_id, status, amount FROM payment_attempts WHERE id = ${attemptId} FOR UPDATE`,
  );
  return byMetadata.rows[0] ?? null;
}

const UNSETTLED = ['open', 'processing'];

/**
 * Applies a payment intent's current status. Idempotent: an attempt already settled is left
 * alone, and the order transitions are conditional updates.
 */
export async function applyIntentStatus(
  tx: Transaction,
  intent: IntentSnapshot,
): Promise<FollowUp> {
  const followUp: FollowUp = { refundIds: [] };
  const attempt = await lockAttempt(tx, intent);
  if (!attempt) return followUp;

  switch (intent.status) {
    case 'succeeded': {
      if (attempt.status === 'succeeded') return followUp;
      await tx.execute(sql`
        UPDATE payment_attempts SET status = 'succeeded', failure_reason = NULL,
          provider_intent_id = coalesce(provider_intent_id, ${intent.id}), updated_at = now()
        WHERE id = ${attempt.id}`);
      const found = await tx.execute<{
        customer_id: string;
        coupon_id: string | null;
        payment_status: PaymentStatus;
        order_number: string;
      }>(
        sql`SELECT customer_id, coupon_id, payment_status, order_number FROM orders WHERE id = ${attempt.order_id} FOR UPDATE`,
      );
      const order = found.rows[0];
      if (!order) return followUp;
      const decision = decidePaymentSucceeded(order.payment_status);
      if (decision === 'paymentSucceeded') {
        await applyOrderEvent(
          tx,
          { id: attempt.order_id, customerId: order.customer_id, couponId: order.coupon_id },
          'paymentSucceeded',
          { outboxPayload: { orderNumber: order.order_number, attemptId: attempt.id } },
        );
        return followUp;
      }
      // Late payment on an expired order, or a second payment: keep the order as it is and
      // refund this payment automatically (no stock, coupon or counter changes).
      await tx.execute(
        sql`UPDATE payment_attempts SET needs_refund = true WHERE id = ${attempt.id}`,
      );
      const refund = await tx.execute<{ id: string }>(sql`
        INSERT INTO refunds (order_id, payment_attempt_id, kind, amount, status)
        VALUES (${attempt.order_id}, ${attempt.id}, 'automatic', ${attempt.amount}, 'pending')
        ON CONFLICT (payment_attempt_id) WHERE status <> 'failed' DO NOTHING
        RETURNING id`);
      followUp.refundIds.push(...refund.rows.map((r) => r.id));
      return followUp;
    }
    case 'failed':
      if (UNSETTLED.includes(attempt.status)) {
        await tx.execute(sql`
          UPDATE payment_attempts SET status = 'failed',
            failure_reason = ${intent.lastPaymentError?.code ?? 'card_declined'}, updated_at = now()
          WHERE id = ${attempt.id}`);
      }
      return followUp;
    case 'canceled':
      if (UNSETTLED.includes(attempt.status)) {
        await tx.execute(sql`
          UPDATE payment_attempts SET status = 'canceled', updated_at = now() WHERE id = ${attempt.id}`);
      }
      return followUp;
    case 'processing':
      if (attempt.status === 'open') {
        await tx.execute(sql`
          UPDATE payment_attempts SET status = 'processing', updated_at = now() WHERE id = ${attempt.id}`);
      }
      return followUp;
    case 'requires_payment_method':
      return followUp;
  }
}

/** refund.succeeded / refund.failed (permanent). Customer refunds change the order. */
export async function applyRefundStatus(tx: Transaction, refund: RefundSnapshot): Promise<void> {
  const found = await tx.execute<{
    id: string;
    order_id: string;
    kind: RefundKind;
    status: string;
  }>(
    sql`SELECT id, order_id, kind, status FROM refunds WHERE provider_refund_id = ${refund.id} FOR UPDATE`,
  );
  const row = found.rows[0];
  if (!row || row.status !== 'pending' || refund.status === 'pending') return;

  await tx.execute(sql`
    UPDATE refunds SET status = ${refund.status}, processed_at = now(),
      failure_reason = ${refund.status === 'failed' ? (refund.failureReason ?? 'provider_error') : null}
    WHERE id = ${row.id}`);

  const order = (
    await tx.execute<{
      customer_id: string;
      coupon_id: string | null;
      payment_status: PaymentStatus;
    }>(
      sql`SELECT customer_id, coupon_id, payment_status FROM orders WHERE id = ${row.order_id} FOR UPDATE`,
    )
  ).rows[0];
  if (!order) return;
  const event =
    refund.status === 'succeeded'
      ? decideRefundSucceeded(row.kind, order.payment_status)
      : decideRefundFailed(row.kind, order.payment_status);
  if (event) {
    await applyOrderEvent(
      tx,
      { id: row.order_id, customerId: order.customer_id, couponId: order.coupon_id },
      event,
    );
  }
}
