// Order jobs run by the worker: delayed expiry, the sweeper, checkout cancellation, refunds and
// reconciliation (tab 4, sections 8, 9 and 11). Every job is idempotent: the queue may run it
// twice, or on two instances.
import { sql } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { type JobQueue } from '../infra/queue.js';
import { type PaymentProvider, ProviderError } from '../providers/payment-provider.js';
import { expireOrderAndCancel, expireOrderInTx } from '../services/expiry.js';
import { applyIntentStatus, applyRefundResult } from '../services/payment-events.js';
import { reconcilePaymentAttempts } from '../services/reconciler.js';

export interface OrderJobDeps {
  db: Database;
  queue: JobQueue;
  payments: PaymentProvider;
  log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void };
}

/** `expire-order` (jobId = order id): the fast path; the sweeper is the safety net. */
export async function runExpireOrder(deps: OrderJobDeps, orderId: string): Promise<boolean> {
  return expireOrderAndCancel(deps.db, deps.queue, orderId, deps.log);
}

/**
 * Sweeper: expires overdue pending orders straight from the database, in batches locked with
 * FOR UPDATE SKIP LOCKED so instances never block on or double-process the same orders.
 */
export async function sweepExpiredOrders(deps: OrderJobDeps, batch = 100): Promise<number> {
  let total = 0;
  for (;;) {
    const result = await deps.db.transaction(async (tx) => {
      const due = await tx.execute<{ id: string }>(sql`
        SELECT id FROM orders WHERE payment_status = 'pending' AND expires_at <= now()
        ORDER BY expires_at LIMIT ${batch} FOR UPDATE SKIP LOCKED`);
      const cancels: string[] = [];
      let expired = 0;
      for (const { id } of due.rows) {
        const outcome = await expireOrderInTx(tx, id);
        if (outcome.expired) expired += 1;
        cancels.push(...outcome.attemptsToCancel);
      }
      return { found: due.rows.length, expired, cancels };
    });
    for (const attemptId of result.cancels) {
      await deps.queue.cancelIntent(attemptId).catch((error: unknown) => {
        deps.log?.warn({ attemptId, err: String(error) }, 'could not queue checkout cancellation');
      });
    }
    total += result.expired;
    if (result.found < batch) return total;
  }
}

/**
 * `cancel-intent`: cancels the provider checkout of an expired order's attempt. If the payment
 * already succeeded (or is processing), the provider refuses; we then apply its real status,
 * which turns a late success into an automatic refund.
 */
export async function runCancelIntent(deps: OrderJobDeps, attemptId: string): Promise<void> {
  const attempt = (
    await deps.db.execute<{ provider_intent_id: string | null; status: string }>(
      sql`SELECT provider_intent_id, status FROM payment_attempts WHERE id = ${attemptId}`,
    )
  ).rows[0];
  if (!attempt?.provider_intent_id || !['open', 'processing'].includes(attempt.status)) return;
  let intent;
  try {
    intent = await deps.payments.cancelIntent(attempt.provider_intent_id, `cancel-${attemptId}`);
  } catch (error) {
    if (error instanceof ProviderError && error.kind === 'permanent' && error.status === 409) {
      intent = await deps.payments.getIntent(attempt.provider_intent_id);
    } else if (error instanceof ProviderError && error.kind === 'permanent') {
      // Retrying cannot help (e.g. the provider no longer knows the intent): record and stop.
      deps.log?.warn(
        { attemptId, status: error.status, err: error.message },
        'checkout cancellation refused',
      );
      return;
    } else {
      throw error; // transient: the job retries with backoff
    }
  }
  const snapshot = intent;
  const followUp = await deps.db.transaction((tx) =>
    applyIntentStatus(tx, {
      id: snapshot.id,
      status: snapshot.status,
      metadata: snapshot.metadata,
      lastPaymentError: snapshot.lastPaymentError,
    }),
  );
  for (const refundId of followUp.refundIds) await deps.queue.processRefund(refundId);
}

/**
 * `process-refund`: calls the provider's refund API with an idempotency key derived from the
 * refund. The provider answers `pending` and reports the result by webhook. Transient errors
 * retry; a permanent failure (or the last attempt) marks the refund failed, which puts a customer
 * refund's order back to paid.
 */
export async function runProcessRefund(
  deps: OrderJobDeps,
  refundId: string,
  ctx: { isFinalAttempt: boolean } = { isFinalAttempt: false },
): Promise<void> {
  const row = (
    await deps.db.execute<{
      status: string;
      amount: number;
      provider_refund_id: string | null;
      provider_intent_id: string | null;
    }>(sql`
      SELECT r.status, r.amount, r.provider_refund_id, a.provider_intent_id
      FROM refunds r JOIN payment_attempts a ON a.id = r.payment_attempt_id
      WHERE r.id = ${refundId}`)
  ).rows[0];
  if (!row || row.status !== 'pending') return;

  const fail = (reason: string) =>
    deps.db.transaction((tx) => applyRefundResult(tx, refundId, 'failed', reason));

  if (!row.provider_intent_id) {
    await fail('provider_error');
    return;
  }
  try {
    const refund = row.provider_refund_id
      ? await deps.payments.getRefund(row.provider_refund_id)
      : await deps.payments.createRefund({
          paymentIntentId: row.provider_intent_id,
          amount: row.amount,
          idempotencyKey: `refund-${refundId}`,
        });
    await deps.db.execute(
      sql`UPDATE refunds SET provider_refund_id = ${refund.id} WHERE id = ${refundId} AND provider_refund_id IS NULL`,
    );
    if (refund.status !== 'pending') {
      await deps.db.transaction((tx) =>
        applyRefundResult(
          tx,
          refundId,
          refund.status as 'succeeded' | 'failed',
          refund.failureReason,
        ),
      );
    }
  } catch (error) {
    if (error instanceof ProviderError && error.kind === 'permanent') {
      deps.log?.warn(
        { refundId, status: error.status, code: error.code },
        'refund refused by the provider',
      );
      await fail(error.code ?? 'provider_error');
      return;
    }
    if (ctx.isFinalAttempt) {
      await fail('provider_error');
      return;
    }
    throw error;
  }
}

/**
 * Reconciliation (every minute): payment attempts whose webhook did not arrive, and refunds
 * still pending (lost webhook or lost job).
 */
export async function runReconcile(
  deps: OrderJobDeps,
  options: { olderThanMs?: number } = {},
): Promise<{ attempts: number; refunds: number }> {
  const olderThanMs = options.olderThanMs ?? 30_000;
  const attempts = await reconcilePaymentAttempts(deps, { olderThanMs });
  const pending = await deps.db.execute<{ id: string }>(sql`
    SELECT id FROM refunds WHERE status = 'pending'
      AND created_at <= now() - ${olderThanMs} * interval '1 millisecond'
    ORDER BY created_at LIMIT 50`);
  for (const { id } of pending.rows) {
    await runProcessRefund(deps, id).catch((error: unknown) => {
      deps.log?.warn(
        { refundId: id, err: String(error) },
        'reconciler could not settle the refund',
      );
    });
  }
  return { attempts: attempts.updated, refunds: pending.rows.length };
}
