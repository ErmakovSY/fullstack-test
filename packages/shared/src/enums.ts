// Status enums and other closed value sets. The arrays are the source of truth; the Zod enums and
// types are derived from them, so the API, the worker, the database checks and the UI agree.
import { z } from 'zod';

/** Customer-facing order status. Always derived from the payment status (see `@fena/domain`). */
export const ORDER_STATUSES = ['open', 'confirmed', 'cancelled', 'refunded'] as const;
export const OrderStatusSchema = z.enum(ORDER_STATUSES).meta({
  id: 'OrderStatus',
  description:
    'open = awaiting payment, confirmed = paid (also while a refund is pending), cancelled = expired, refunded.',
});
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/** Payment status of an order: the state machine. */
export const PAYMENT_STATUSES = [
  'pending',
  'paid',
  'refund_pending',
  'refunded',
  'expired',
] as const;
export const PaymentStatusSchema = z.enum(PAYMENT_STATUSES).meta({ id: 'PaymentStatus' });
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

/** One try to pay an order. */
export const PAYMENT_ATTEMPT_STATUSES = [
  'open',
  'processing',
  'succeeded',
  'failed',
  'canceled',
] as const;
export const PaymentAttemptStatusSchema = z
  .enum(PAYMENT_ATTEMPT_STATUSES)
  .meta({ id: 'PaymentAttemptStatus' });
export type PaymentAttemptStatus = z.infer<typeof PaymentAttemptStatusSchema>;

export const REFUND_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export const RefundStatusSchema = z.enum(REFUND_STATUSES).meta({ id: 'RefundStatus' });
export type RefundStatus = z.infer<typeof RefundStatusSchema>;

/** customer = requested by the customer; automatic = late or duplicate payment, no side effects. */
export const REFUND_KINDS = ['customer', 'automatic'] as const;
export const RefundKindSchema = z.enum(REFUND_KINDS).meta({ id: 'RefundKind' });
export type RefundKind = z.infer<typeof RefundKindSchema>;

export const NOTIFICATION_STATUSES = ['pending', 'sent', 'failed'] as const;
export const NotificationStatusSchema = z
  .enum(NOTIFICATION_STATUSES)
  .meta({ id: 'NotificationStatus' });
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;

export const NOTIFICATION_TYPES = ['order_confirmation'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const COUPON_REDEMPTION_STATUSES = ['reserved', 'redeemed', 'released'] as const;
export type CouponRedemptionStatus = (typeof COUPON_REDEMPTION_STATUSES)[number];

export const TAX_CATEGORIES = ['standard', 'reduced', 'zero'] as const;
export const TaxCategorySchema = z.enum(TAX_CATEGORIES).meta({ id: 'TaxCategory' });
export type TaxCategory = z.infer<typeof TaxCategorySchema>;

/** Where an order line's VAT rate came from, snapshotted on the line. */
export const VAT_RATE_SOURCES = ['database', 'last_known'] as const;
export const VatRateSourceSchema = z.enum(VAT_RATE_SOURCES).meta({
  id: 'VatRateSource',
  description: 'database = current rate; last_known = fallback used while the rate source failed.',
});
export type VatRateSource = z.infer<typeof VatRateSourceSchema>;

/** Actions the UI may offer for an order, computed by the API from its state. */
export const ORDER_ACTIONS = ['pay', 'refund'] as const;
export const OrderActionSchema = z.enum(ORDER_ACTIONS).meta({
  id: 'OrderAction',
  description:
    'pay: start or resume the hosted checkout (open/pending and not past expiresAt). refund: request a full refund (confirmed/paid).',
});
export type OrderAction = z.infer<typeof OrderActionSchema>;

/** Approximate availability shown in the catalogue (display only, never used for stock checks). */
export const STOCK_LEVELS = ['in_stock', 'low', 'out_of_stock', 'backorder'] as const;
export const StockLevelSchema = z.enum(STOCK_LEVELS).meta({
  id: 'StockLevel',
  description:
    'Approximate availability: in_stock, low (5 or fewer available), out_of_stock (cannot be ordered), backorder (none available but selling out of stock is allowed).',
});
export type StockLevel = z.infer<typeof StockLevelSchema>;

/** Test cards that the UI shortcuts preselect on the hosted checkout. */
export const TEST_CARD_SHORTCUTS = ['success', 'declined'] as const;
export const TestCardShortcutSchema = z.enum(TEST_CARD_SHORTCUTS).meta({ id: 'TestCardShortcut' });
export type TestCardShortcut = z.infer<typeof TestCardShortcutSchema>;

/**
 * Known `failureReason` values of a failed payment attempt (provider decline codes plus our own).
 * The field stays a free string: a real provider may add codes, so the UI needs a fallback.
 */
export const PAYMENT_FAILURE_REASONS = [
  'card_declined',
  'insufficient_funds',
  'authentication_failed',
  'expired',
  'provider_error',
] as const;
export type PaymentFailureReason = (typeof PAYMENT_FAILURE_REASONS)[number];

/** Known `failureReason` values of a permanently failed refund. Free string, as above. */
export const REFUND_FAILURE_REASONS = ['refund_declined_by_bank', 'provider_error'] as const;
export type RefundFailureReason = (typeof REFUND_FAILURE_REASONS)[number];
