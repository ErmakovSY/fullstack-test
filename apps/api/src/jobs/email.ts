// Confirmation email (tab 4, section 10; content per tab 2, section 4.4). The notification row
// is the guard: never sent twice, and a `failed` state stays visible for manual follow-up. The
// notification id is the provider's Idempotency-Key, so a retry after a crash between "sent" and
// "recorded" gets the first message back instead of sending a second email. Email problems never
// touch the order.
import { type Order } from '@fena/shared';
import { sql } from 'drizzle-orm';
import { type Database } from '../db/client.js';
import { type EmailProvider, EmailProviderError } from '../providers/email-provider.js';
import { loadOrderRow, orderView } from '../services/order-view.js';

export interface EmailJobDeps {
  db: Database;
  email: EmailProvider;
  from: string;
  /** Link target for "view your order" (the web app). */
  webBaseUrl: string;
  log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void };
}

export type EmailJobResult = 'sent' | 'already_sent' | 'failed_permanent' | 'already_failed';

/** Thrown for a transient failure: the job is retried (honouring Retry-After). */
export class RetryableEmailError extends Error {
  override readonly name = 'RetryableEmailError';
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100);
}

export function renderConfirmationEmail(order: Order, customerName: string, orderUrl: string) {
  const money = (minor: number) => formatMoney(minor, order.currency);
  const subject = `Order ${order.orderNumber} confirmed`;
  const rows = order.lines
    .map(
      (line) =>
        `<tr><td>${escape(line.name)}</td><td align="right">${line.quantity}</td><td align="right">${money(line.unitNetMinor)}</td>` +
        `<td align="right">${line.discountMinor ? `−${money(line.discountMinor)}` : ''}</td><td align="right">${line.vatRateBps / 100}%</td><td align="right">${money(line.lineTotalMinor)}</td></tr>`,
    )
    .join('');
  const t = order.totals;
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#1d2330">
<h1 style="font-size:20px">Thank you, ${escape(customerName)}!</h1>
<p>Your payment for order <strong>${escape(order.orderNumber)}</strong> was received.</p>
<table cellpadding="6" style="border-collapse:collapse;width:100%;max-width:640px">
<thead><tr><th align="left">Product</th><th align="right">Qty</th><th align="right">Unit (net)</th><th align="right">Discount</th><th align="right">VAT</th><th align="right">Total</th></tr></thead>
<tbody>${rows}</tbody></table>
<table cellpadding="4" style="margin-top:12px">
<tr><td>Subtotal (net)</td><td align="right">${money(t.subtotalNetMinor)}</td></tr>
${t.discountTotalMinor ? `<tr><td>Discount${order.coupon ? ` (${escape(order.coupon.code)})` : ''}</td><td align="right">−${money(t.discountTotalMinor)}</td></tr>` : ''}
<tr><td>VAT</td><td align="right">${money(t.vatTotalMinor)}</td></tr>
<tr><td><strong>Total paid</strong></td><td align="right"><strong>${money(t.totalMinor)}</strong></td></tr>
</table>
<p>Currency: ${order.currency} · Delivery country: ${order.deliveryCountry}</p>
<p><a href="${escape(orderUrl)}">View your order</a></p>
</body></html>`;
  const text = [
    `Thank you, ${customerName}!`,
    `Order ${order.orderNumber} is confirmed.`,
    '',
    ...order.lines.map(
      (l) =>
        `${l.quantity} × ${l.name}: ${money(l.lineTotalMinor)}${l.discountMinor ? ` (discount ${money(l.discountMinor)})` : ''}, VAT ${l.vatRateBps / 100}%`,
    ),
    '',
    `Subtotal (net): ${money(t.subtotalNetMinor)}`,
    `Discount: ${money(t.discountTotalMinor)}`,
    `VAT: ${money(t.vatTotalMinor)}`,
    `Total paid: ${money(t.totalMinor)} (${order.currency})`,
    '',
    `View your order: ${orderUrl}`,
  ].join('\n');
  return { subject, html, text };
}

export async function sendConfirmationEmail(
  deps: EmailJobDeps,
  orderId: string,
  ctx: { isFinalAttempt: boolean; crashAfterSend?: boolean } = { isFinalAttempt: false },
): Promise<EmailJobResult> {
  await deps.db.execute(sql`
    INSERT INTO notifications (order_id, type, status) VALUES (${orderId}, 'order_confirmation', 'pending')
    ON CONFLICT (order_id, type) DO NOTHING`);
  const notification = (
    await deps.db.execute<{ id: string; status: string }>(
      sql`SELECT id, status FROM notifications WHERE order_id = ${orderId} AND type = 'order_confirmation'`,
    )
  ).rows[0];
  if (!notification) throw new Error(`notification for ${orderId} missing`);
  if (notification.status === 'sent') return 'already_sent';
  if (notification.status === 'failed') return 'already_failed';

  const order = await loadOrderRow(deps.db, orderId);
  if (!order) throw new Error(`order ${orderId} missing`);
  const customer = (
    await deps.db.execute<{ name: string; email: string }>(
      sql`SELECT name, email FROM customers WHERE id = ${order.customerId}`,
    )
  ).rows[0];
  const view = await orderView(deps.db, order, new Date());
  const content = renderConfirmationEmail(
    view,
    customer?.name ?? 'customer',
    `${deps.webBaseUrl.replace(/\/$/, '')}/orders/${order.id}`,
  );

  await deps.db.execute(
    sql`UPDATE notifications SET attempts = attempts + 1, updated_at = now() WHERE id = ${notification.id}`,
  );
  let messageId: string;
  try {
    ({ messageId } = await deps.email.send({
      from: deps.from,
      to: order.email,
      ...content,
      idempotencyKey: notification.id,
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const permanent = error instanceof EmailProviderError && error.kind === 'permanent';
    const final = permanent || ctx.isFinalAttempt;
    await deps.db.execute(sql`
      UPDATE notifications SET last_error = ${message}, updated_at = now(),
        status = ${final ? 'failed' : 'pending'}
      WHERE id = ${notification.id}`);
    if (permanent) {
      deps.log?.warn(
        { orderId, err: message },
        'confirmation email failed permanently, not retried',
      );
      return 'failed_permanent';
    }
    throw new RetryableEmailError(
      message,
      error instanceof EmailProviderError ? error.retryAfterMs : undefined,
    );
  }
  // Test hook: a crash after the provider accepted the email but before we recorded it.
  if (ctx.crashAfterSend) throw new RetryableEmailError('simulated crash after send');
  await deps.db.execute(sql`
    UPDATE notifications SET status = 'sent', provider_message_id = ${messageId}, last_error = NULL,
      updated_at = now()
    WHERE id = ${notification.id}`);
  return 'sent';
}
