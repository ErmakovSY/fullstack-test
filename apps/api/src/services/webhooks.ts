// Payment webhooks (tab 4, section 8): verify the signature and timestamp, then in ONE transaction
// record the event id (a duplicate ends here) and apply it. The caller answers 200 only after the
// commit; any error is a 500 so the provider retries. Recording and applying separately would
// lose the event if the process crashed in between.
import { PaymentWebhookEventSchema } from '@fena/shared';
import { sql } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { AppError } from '../errors.js';
import { type JobQueue } from '../infra/queue.js';
import { verifyWebhookSignature } from '../providers/webhook-signature.js';
import { type FollowUp, applyIntentStatus, applyRefundStatus } from './payment-events.js';

export interface WebhookDeps {
  db: Database;
  queue: JobQueue;
  webhookSecret: string;
  log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void };
}

export async function handlePaymentWebhook(
  deps: WebhookDeps,
  rawBody: string | undefined,
  signature: string | undefined,
): Promise<{ duplicate: boolean }> {
  const check = verifyWebhookSignature({
    payload: rawBody ?? '',
    header: signature,
    secret: deps.webhookSecret,
  });
  if (!check.ok)
    throw new AppError('INVALID_SIGNATURE', `Webhook signature rejected (${check.reason})`);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody ?? '');
  } catch {
    parsedJson = null;
  }
  const parsed = PaymentWebhookEventSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw AppError.detailed('VALIDATION_ERROR', 'Unrecognised webhook event', {
      issues: parsed.error.issues.map((i) => ({
        path: ['body', ...i.path.map(String)],
        message: i.message,
      })),
    });
  }
  const event = parsed.data;

  const result = await deps.db.transaction(async (tx) => {
    const inserted = await tx.execute(sql`
      INSERT INTO webhook_events (provider_event_id, type) VALUES (${event.id}, ${event.type})
      ON CONFLICT (provider_event_id) DO NOTHING`);
    if (inserted.rowCount === 0)
      return { duplicate: true, followUp: { refundIds: [] } satisfies FollowUp };

    let followUp: FollowUp = { refundIds: [] };
    const object = event.data.object;
    if (object.object === 'payment_intent') {
      followUp = await applyIntentStatus(tx, {
        id: object.id,
        status: object.status,
        metadata: object.metadata,
        lastPaymentError: object.last_payment_error ?? null,
      });
    } else {
      await applyRefundStatus(tx, {
        id: object.id,
        status: object.status,
        failureReason: object.failure_reason ?? null,
      });
    }
    await tx.execute(
      sql`UPDATE webhook_events SET processed_at = now() WHERE provider_event_id = ${event.id}`,
    );
    return { duplicate: false, followUp };
  });

  for (const refundId of result.followUp.refundIds) {
    // If queueing fails the refund row stays pending; the reconciler of refunds (B6) picks it up.
    await deps.queue.processRefund(refundId).catch((error: unknown) => {
      deps.log?.warn({ refundId, err: String(error) }, 'could not queue the automatic refund');
    });
  }
  return { duplicate: result.duplicate };
}
