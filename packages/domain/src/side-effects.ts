// What each event changes (tab 2, section 5), as data. The API and the worker apply exactly one row
// per transaction: the status change, stock, coupon and counters together, or nothing.
import type { CouponRedemptionStatus, PaymentStatus, RefundKind } from '@fena/shared';

export const ORDER_EVENTS = [
  'orderCreated',
  'paymentSucceeded',
  'paymentFailed',
  'orderExpired',
  'refundRequested',
  'refundCompleted',
  'refundFailedPermanently',
  'latePaymentAutoRefunded',
  'duplicatePaymentAutoRefunded',
] as const;
export type OrderEvent = (typeof ORDER_EVENTS)[number];

/** Multiplier applied to each line's quantity: −1, 0 or +1. */
type Sign = -1 | 0 | 1;

export interface OrderEventEffect {
  /** Payment statuses the event applies to (the `WHERE payment_status IN (...)`); null = new order. */
  from: readonly PaymentStatus[] | null;
  /** New payment status; null = unchanged. The order status follows via `orderStatusFor`. */
  to: PaymentStatus | null;
  /** Per line: in_stock += sign × qty, stock_reserved += sign × qty. */
  stock: { inStock: Sign; reserved: Sign };
  /** What happens to the order's coupon redemption (when the order has a coupon). */
  coupon: 'reserve' | 'redeem' | 'release' | null;
  /** Customer counter changes; completed never goes below 0. */
  counters: { completedOrders: Sign; abandonedOrders: 0 | 1 };
  /** Event written to outbox_events in the same transaction. */
  outboxEvent: 'OrderPaid' | null;
  /** The successful payment attempt is flagged needs_refund and an automatic refund is queued. */
  autoRefund: boolean;
}

const NO_STOCK = { inStock: 0, reserved: 0 } as const;
const NO_COUNTERS = { completedOrders: 0, abandonedOrders: 0 } as const;

export const ORDER_EVENT_EFFECTS = {
  orderCreated: {
    from: null,
    to: 'pending',
    stock: { inStock: 0, reserved: 1 },
    coupon: 'reserve',
    counters: NO_COUNTERS,
    outboxEvent: null,
    autoRefund: false,
  },
  paymentSucceeded: {
    from: ['pending'],
    to: 'paid',
    stock: { inStock: -1, reserved: -1 },
    coupon: 'redeem',
    counters: { completedOrders: 1, abandonedOrders: 0 },
    outboxEvent: 'OrderPaid',
    autoRefund: false,
  },
  paymentFailed: {
    from: ['pending'],
    to: null,
    stock: NO_STOCK,
    coupon: null,
    counters: NO_COUNTERS,
    outboxEvent: null,
    autoRefund: false,
  },
  orderExpired: {
    from: ['pending'],
    to: 'expired',
    stock: { inStock: 0, reserved: -1 },
    coupon: 'release',
    counters: { completedOrders: 0, abandonedOrders: 1 },
    outboxEvent: null,
    autoRefund: false,
  },
  refundRequested: {
    from: ['paid'],
    to: 'refund_pending',
    stock: NO_STOCK,
    coupon: null,
    counters: NO_COUNTERS,
    outboxEvent: null,
    autoRefund: false,
  },
  refundCompleted: {
    from: ['refund_pending'],
    to: 'refunded',
    stock: { inStock: 1, reserved: 0 },
    coupon: 'release',
    counters: { completedOrders: -1, abandonedOrders: 0 },
    outboxEvent: null,
    autoRefund: false,
  },
  refundFailedPermanently: {
    from: ['refund_pending'],
    to: 'paid',
    stock: NO_STOCK,
    coupon: null,
    counters: NO_COUNTERS,
    outboxEvent: null,
    autoRefund: false,
  },
  latePaymentAutoRefunded: {
    from: ['expired'],
    to: null,
    stock: NO_STOCK,
    coupon: null,
    counters: NO_COUNTERS,
    outboxEvent: null,
    autoRefund: true,
  },
  duplicatePaymentAutoRefunded: {
    from: ['paid', 'refund_pending', 'refunded'],
    to: null,
    stock: NO_STOCK,
    coupon: null,
    counters: NO_COUNTERS,
    outboxEvent: null,
    autoRefund: true,
  },
} as const satisfies Record<OrderEvent, OrderEventEffect>;

export function effectOf(event: OrderEvent): OrderEventEffect {
  return ORDER_EVENT_EFFECTS[event];
}

/** Stock deltas for one line of `quantity` units. */
export function stockDeltas(
  event: OrderEvent,
  quantity: number,
): { inStockDelta: number; reservedDelta: number } {
  const { stock } = ORDER_EVENT_EFFECTS[event];
  // `+ 0` turns −0 into 0 so callers and tests never see a negative zero.
  return {
    inStockDelta: stock.inStock * quantity + 0,
    reservedDelta: stock.reserved * quantity + 0,
  };
}

export interface CustomerCounters {
  completedOrdersCount: number;
  abandonedOrdersCount: number;
}

/** Counters after the event; completed orders never go below 0. */
export function applyCounterEffect(
  counters: CustomerCounters,
  event: OrderEvent,
): CustomerCounters {
  const { counters: change } = ORDER_EVENT_EFFECTS[event];
  return {
    completedOrdersCount: Math.max(0, counters.completedOrdersCount + change.completedOrders),
    abandonedOrdersCount: Math.max(0, counters.abandonedOrdersCount + change.abandonedOrders),
  };
}

const REDEMPTION_TRANSITIONS = {
  reserve: { from: null, to: 'reserved' },
  redeem: { from: ['reserved'], to: 'redeemed' },
  release: { from: ['reserved', 'redeemed'], to: 'released' },
} as const satisfies Record<
  NonNullable<OrderEventEffect['coupon']>,
  { from: readonly CouponRedemptionStatus[] | null; to: CouponRedemptionStatus }
>;

/** The coupon_redemptions status change for an event, or null when the coupon is untouched. */
export function couponRedemptionChange(
  event: OrderEvent,
): { from: readonly CouponRedemptionStatus[] | null; to: CouponRedemptionStatus } | null {
  const { coupon } = ORDER_EVENT_EFFECTS[event];
  return coupon === null ? null : REDEMPTION_TRANSITIONS[coupon];
}

/** Redemptions that count against maxUses. */
export function countsAgainstUsage(status: CouponRedemptionStatus): boolean {
  return status === 'reserved' || status === 'redeemed';
}

/**
 * Which event a `payment_intent.succeeded` means for the order. The result follows what actually
 * happened: a pending order is paid; an expired order keeps its status and the payment is
 * refunded; an order already paid (or refunding, or refunded) by another attempt keeps its status
 * and the extra payment is refunded.
 */
export function decidePaymentSucceeded(
  current: PaymentStatus,
): 'paymentSucceeded' | 'latePaymentAutoRefunded' | 'duplicatePaymentAutoRefunded' {
  if (current === 'pending') return 'paymentSucceeded';
  if (current === 'expired') return 'latePaymentAutoRefunded';
  return 'duplicatePaymentAutoRefunded';
}

/** `payment_intent.payment_failed`: recorded on the attempt; the order changes only if pending. */
export function decidePaymentFailed(current: PaymentStatus): 'paymentFailed' | null {
  return current === 'pending' ? 'paymentFailed' : null;
}

/**
 * `refund.succeeded`: a customer refund completes the refund_pending order. Automatic refunds
 * (late or duplicate payments) never touch the order. Anything else is a duplicate or
 * out-of-order event and is ignored.
 */
export function decideRefundSucceeded(
  kind: RefundKind,
  current: PaymentStatus,
): 'refundCompleted' | null {
  return kind === 'customer' && current === 'refund_pending' ? 'refundCompleted' : null;
}

/** A permanent refund failure puts a customer-refund order back to paid; transient ones retry. */
export function decideRefundFailed(
  kind: RefundKind,
  current: PaymentStatus,
): 'refundFailedPermanently' | null {
  return kind === 'customer' && current === 'refund_pending' ? 'refundFailedPermanently' : null;
}
