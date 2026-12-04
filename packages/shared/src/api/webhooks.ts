// POST /webhooks/payments: called by the payment provider only. Backend-internal contract,
// finalised with payment-sim in step B3; the web app never calls it.
import { z } from 'zod';

export const PAYMENT_WEBHOOK_EVENT_TYPES = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'refund.succeeded',
  'refund.failed',
] as const;
export const PaymentWebhookEventTypeSchema = z
  .enum(PAYMENT_WEBHOOK_EVENT_TYPES)
  .meta({ id: 'PaymentWebhookEventType' });
export type PaymentWebhookEventType = z.infer<typeof PaymentWebhookEventTypeSchema>;

/** Signature header: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. */
export const PAYMENT_SIGNATURE_HEADER = 'Fena-Signature' as const;

export const PaymentIntentObjectSchema = z.looseObject({
  object: z.literal('payment_intent'),
  id: z.string(),
  status: z.enum(['requires_payment_method', 'processing', 'succeeded', 'failed', 'canceled']),
  amount: z.number().int(),
  currency: z.string(),
  metadata: z.looseObject({ order_id: z.string().optional() }),
  last_payment_error: z.object({ code: z.string(), message: z.string() }).nullable().optional(),
});

export const RefundObjectSchema = z.looseObject({
  object: z.literal('refund'),
  id: z.string(),
  payment_intent: z.string(),
  status: z.enum(['pending', 'succeeded', 'failed']),
  amount: z.number().int(),
  failure_reason: z.string().nullable().optional(),
});

export const PaymentWebhookEventSchema = z
  .looseObject({
    /** Unique event id, recorded in webhook_events so duplicates are applied once. */
    id: z.string().min(1),
    type: PaymentWebhookEventTypeSchema,
    /** Unix seconds. */
    created: z.number().int(),
    data: z.object({
      object: z.discriminatedUnion('object', [PaymentIntentObjectSchema, RefundObjectSchema]),
    }),
  })
  .meta({ id: 'PaymentWebhookEvent' });
export type PaymentWebhookEvent = z.infer<typeof PaymentWebhookEventSchema>;

export const WebhookAckSchema = z.object({ received: z.literal(true) }).meta({ id: 'WebhookAck' });
export type WebhookAck = z.infer<typeof WebhookAckSchema>;
