// Expiry (tab 4, section 9): authoritative and independent of the provider. One transaction:
// pending → expired where expires_at <= now(), stock reservation and coupon use released,
// abandonedOrdersCount +1. Safe to run twice and from several places (delayed job, sweeper,
// read path). Open provider checkouts are cancelled afterwards by a job.
import { sql } from 'drizzle-orm';
import { type Database, type Transaction } from '../db/client.js';
import { type JobQueue } from '../infra/queue.js';
import { applyOrderEvent } from './order-effects.js';

export interface ExpireResult {
  expired: boolean;
  /** Attempts whose provider checkout must be cancelled (cancel-intent jobs). */
  attemptsToCancel: string[];
}

export async function expireOrder(db: Database, orderId: string): Promise<ExpireResult> {
  return db.transaction((tx) => expireOrderInTx(tx, orderId));
}

/** The expiry itself, in the caller's transaction (the sweeper expires a batch in one). */
export async function expireOrderInTx(tx: Transaction, orderId: string): Promise<ExpireResult> {
  const found = await tx.execute<{ customer_id: string; coupon_id: string | null }>(
    sql`SELECT customer_id, coupon_id FROM orders WHERE id = ${orderId} FOR UPDATE`,
  );
  const row = found.rows[0];
  if (!row) return { expired: false, attemptsToCancel: [] };
  const expired = await applyOrderEvent(
    tx,
    { id: orderId, customerId: row.customer_id, couponId: row.coupon_id },
    'orderExpired',
    { extraCondition: sql`expires_at <= now()` },
  );
  if (!expired) return { expired: false, attemptsToCancel: [] };

  // An attempt that never reached the provider has nothing to cancel there.
  await tx.execute(sql`
      UPDATE payment_attempts SET status = 'canceled', failure_reason = 'expired', updated_at = now()
      WHERE order_id = ${orderId} AND status IN ('open', 'processing') AND provider_intent_id IS NULL`);
  const open = await tx.execute<{ id: string }>(sql`
      SELECT id FROM payment_attempts
      WHERE order_id = ${orderId} AND status IN ('open', 'processing') AND provider_intent_id IS NOT NULL`);
  return { expired: true, attemptsToCancel: open.rows.map((r) => r.id) };
}

/** Expire, then queue the checkout cancellations (best effort: the intent also expires itself). */
export async function expireOrderAndCancel(
  db: Database,
  queue: JobQueue,
  orderId: string,
  log?: { warn(obj: object, msg: string): void },
): Promise<boolean> {
  const result = await expireOrder(db, orderId);
  for (const attemptId of result.attemptsToCancel) {
    await queue.cancelIntent(attemptId).catch((error: unknown) => {
      log?.warn({ attemptId, err: String(error) }, 'could not queue checkout cancellation');
    });
  }
  return result.expired;
}

/** Expires the given order if it is pending and overdue (read path). */
export async function expireIfOverdue(
  db: Database,
  queue: JobQueue,
  order: { id: string; paymentStatus: string; expiresAt: Date },
  now: Date,
  log?: { warn(obj: object, msg: string): void },
): Promise<boolean> {
  if (order.paymentStatus !== 'pending' || order.expiresAt.getTime() > now.getTime()) return false;
  return expireOrderAndCancel(db, queue, order.id, log);
}
