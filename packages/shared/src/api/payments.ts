// POST /orders/:orderId/payments (start or resume checkout) and POST /orders/:orderId/refund.
import { z } from 'zod';
import { TestCardShortcutSchema } from '../enums.js';
import { DateTimeSchema } from '../primitives.js';
import { OrderSchema, PaymentAttemptSchema, RefundSchema } from './orders.js';

export const StartPaymentRequestSchema = z
  .object({
    /** UI shortcut: preselect the success or the declined test card on the hosted checkout. */
    testCard: TestCardShortcutSchema.optional(),
  })
  .meta({ id: 'StartPaymentRequest' });
export type StartPaymentRequest = z.infer<typeof StartPaymentRequestSchema>;

export const StartPaymentResponseSchema = z
  .object({
    attempt: PaymentAttemptSchema,
    /** Hosted checkout page on the payment provider. Redirect the browser here. */
    checkoutUrl: z.url(),
    /** The checkout refuses payment after this time (same as the order's expiresAt). */
    expiresAt: DateTimeSchema,
    /** True when an already open checkout was returned instead of creating a new one. */
    resumed: z.boolean(),
  })
  .meta({ id: 'StartPaymentResponse' });
export type StartPaymentResponse = z.infer<typeof StartPaymentResponseSchema>;

/** The refund request has no body; the Idempotency-Key header is required. */
export const RefundRequestSchema = z.object({}).meta({ id: 'RefundRequest' });
export type RefundRequest = z.infer<typeof RefundRequestSchema>;

export const RefundResponseSchema = z
  .object({
    /** The active refund (a repeated request returns the same one). */
    refund: RefundSchema,
    /** The order after the request: confirmed / refund_pending. */
    order: OrderSchema,
  })
  .meta({ id: 'RefundResponse' });
export type RefundResponse = z.infer<typeof RefundResponseSchema>;
