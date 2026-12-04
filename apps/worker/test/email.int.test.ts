// Worker: outbox relay and confirmation email (tab 5, section 4, worker row).
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FX,
  type Stack,
  emailSim,
  notification,
  one,
  paidOrder,
  startStack,
  waitFor,
} from './support/stack.js';
import { sendConfirmationEmail, HttpEmailProvider } from '@fena/api/lib';

let s: Stack;
let mail: ReturnType<typeof emailSim>;

beforeAll(async () => {
  s = await startStack();
  mail = emailSim(s);
});
afterAll(async () => {
  await s.close();
});
beforeEach(async () => {
  await s.reset();
});

const sentNotification = (orderId: string) =>
  waitFor('notification settled', async () => {
    const row = await notification(s, orderId);
    return row && row.status !== 'pending' ? row : null;
  });

describe('confirmation email', () => {
  it('is sent after payment with the order details', async () => {
    const { order } = await paidOrder(
      s,
      FX.coupons,
      [
        { productId: 'fx_chair', quantity: 2 },
        { productId: 'fx_mug', quantity: 1 },
      ],
      'FURN15',
    );
    expect(await sentNotification(order.id)).toMatchObject({ status: 'sent', attempts: 1 });
    const [message] = await mail.messages();
    expect(message?.to).toBe(FX.coupons);
    expect(message?.subject).toBe(`Order ${order.orderNumber} confirmed`);
    for (const part of [
      'Fixture Chair',
      'Fixture Mug',
      'FURN15',
      '£100.00',
      '−£30.00',
      'Total paid',
      '£216.60',
    ]) {
      expect(message?.html).toContain(part);
    }
    expect(message?.text).toContain('Total paid: £216.60 (GBP)');
    expect(
      await one(s, sql`SELECT published_at IS NOT NULL AS published FROM outbox_events`),
    ).toEqual({ published: true });
  });

  it('503 twice, then succeeds', async () => {
    await mail.faults({ failNext: { count: 2, status: 503 } });
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    expect(await sentNotification(order.id)).toMatchObject({ status: 'sent', attempts: 3 });
    expect(await mail.messages()).toHaveLength(1);
  });

  it('honours Retry-After on 429', async () => {
    await mail.faults({ failNext: { count: 1, status: 429, retryAfterSeconds: 1 } });
    const started = Date.now();
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    expect(await sentNotification(order.id)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
  });

  it('a hard bounce is not retried: the notification fails and the order stays paid', async () => {
    await mail.faults({ bounce: [FX.gb] });
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    const row = await sentNotification(order.id);
    expect(row).toMatchObject({ status: 'failed', attempts: 1 });
    expect(row.last_error).toContain('bounce');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await notification(s, order.id))?.attempts).toBe(1);
    expect(
      await one(s, sql`SELECT payment_status, order_status FROM orders WHERE id = ${order.id}`),
    ).toEqual({
      payment_status: 'paid',
      order_status: 'confirmed',
    });
  });

  it('a crash after sending but before recording does not send a second email', async () => {
    let crashes = 1;
    s.hooks.crashAfterEmailSend = () => crashes-- > 0;
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    expect(await sentNotification(order.id)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(await mail.messages()).toHaveLength(1);
  });

  it('a duplicate email job sends once', async () => {
    const { order } = await paidOrder(s, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    await sentNotification(order.id);
    // The job runs again (redelivered after a worker crash, or queued twice).
    const deps = {
      db: s.t.runtime.database.db,
      email: new HttpEmailProvider({
        baseUrl: process.env.EMAIL_PROVIDER_URL ?? '',
        apiKey: s.emailKey,
      }),
      from: 'orders@fena.local',
      webBaseUrl: 'http://localhost:5173',
    };
    expect(await sendConfirmationEmail(deps, order.id)).toBe('already_sent');
    await s.notifications.queue.add(
      'send-confirmation-email',
      { orderId: order.id },
      { jobId: `again-${order.id}` },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await mail.messages()).toHaveLength(1);
  });
});
