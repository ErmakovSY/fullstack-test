// Outbox relay (tab 4, section 10): publishes outbox events written in the payment transaction.
// Locks a batch with SKIP LOCKED (several relays never take the same rows), adds the job, then
// marks the events published, in one transaction. A crash between adding and marking only adds
// the job again on the next run, and the job id absorbs the duplicate.
import { sql } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { type NotificationQueue } from '../infra/queue.js';

export interface RelayDeps {
  db: Database;
  notifications: NotificationQueue;
}

export async function relayOutbox(
  deps: RelayDeps,
  options: { batch?: number; crashAfterEnqueue?: boolean } = {},
): Promise<number> {
  return deps.db.transaction(async (tx) => {
    const events = await tx.execute<{
      id: number;
      type: string;
      payload: { orderId?: string };
    }>(sql`
      SELECT id, type, payload FROM outbox_events WHERE published_at IS NULL
      ORDER BY id LIMIT ${options.batch ?? 50} FOR UPDATE SKIP LOCKED`);
    if (events.rows.length === 0) return 0;
    for (const event of events.rows) {
      if (event.type === 'OrderPaid' && event.payload.orderId) {
        await deps.notifications.confirmationEmail(event.payload.orderId);
      }
    }
    // Test hook: the process dies after publishing and before recording it.
    if (options.crashAfterEnqueue) throw new Error('simulated relay crash');
    const ids = events.rows.map((e) => Number(e.id));
    await tx.execute(
      sql`UPDATE outbox_events SET published_at = now() WHERE id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    return ids.length;
  });
}
