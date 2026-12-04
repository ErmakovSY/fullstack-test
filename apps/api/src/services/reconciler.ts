// Reconciler (tab 4, section 8): for attempts still open or processing after a short delay, ask
// the provider and apply the result the same way as a webhook. Recovers lost webhooks. The worker
// runs it every minute (B6); it is safe to run on several instances (row locks, idempotent apply).
import { sql } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { type JobQueue } from '../infra/queue.js';
import { type PaymentProvider, ProviderError } from '../providers/payment-provider.js';
import { applyIntentStatus } from './payment-events.js';

export interface ReconcileDeps {
  db: Database;
  payments: PaymentProvider;
  queue: JobQueue;
  log?: { warn(obj: object, msg: string): void };
}

export async function reconcilePaymentAttempts(
  deps: ReconcileDeps,
  options: { olderThanMs?: number; limit?: number } = {},
): Promise<{ checked: number; updated: number }> {
  const olderThanMs = options.olderThanMs ?? 30_000;
  const candidates = await deps.db.execute<{
    id: string;
    provider_intent_id: string;
    status: string;
  }>(sql`
    SELECT id, provider_intent_id, status FROM payment_attempts
    WHERE status IN ('open', 'processing') AND provider_intent_id IS NOT NULL
      AND updated_at <= now() - ${olderThanMs} * interval '1 millisecond'
    ORDER BY updated_at LIMIT ${options.limit ?? 50}`);

  let updated = 0;
  for (const candidate of candidates.rows) {
    let intent;
    try {
      intent = await deps.payments.getIntent(candidate.provider_intent_id);
    } catch (error) {
      deps.log?.warn(
        {
          attemptId: candidate.id,
          err: error instanceof ProviderError ? error.message : String(error),
        },
        'reconciler could not read the intent',
      );
      continue;
    }
    if (intent.status === 'requires_payment_method') continue;
    const followUp = await deps.db.transaction((tx) =>
      applyIntentStatus(tx, {
        id: intent.id,
        status: intent.status,
        metadata: intent.metadata,
        lastPaymentError: intent.lastPaymentError,
      }),
    );
    for (const refundId of followUp.refundIds)
      await deps.queue.processRefund(refundId).catch(() => undefined);
    updated += 1;
  }
  return { checked: candidates.rows.length, updated };
}
