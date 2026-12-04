// The order/payment state machine. The payment status is the state; the order status is derived
// from it, so the two columns (written in one conditional UPDATE) can never disagree.
import type { OrderAction, OrderStatus, PaymentStatus } from '@fena/shared';

/**
 * Allowed payment-status transitions:
 *   pending → paid | expired
 *   paid → refund_pending
 *   refund_pending → refunded | paid (refund failed permanently)
 *   refunded, expired: terminal
 * A failed payment attempt is not a transition: the order stays pending.
 */
export const PAYMENT_TRANSITIONS = {
  pending: ['paid', 'expired'],
  paid: ['refund_pending'],
  refund_pending: ['refunded', 'paid'],
  refunded: [],
  expired: [],
} as const satisfies Record<PaymentStatus, readonly PaymentStatus[]>;

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return (PAYMENT_TRANSITIONS[from] as readonly PaymentStatus[]).includes(to);
}

export function isTerminal(status: PaymentStatus): boolean {
  return PAYMENT_TRANSITIONS[status].length === 0;
}

export const ORDER_STATUS_BY_PAYMENT_STATUS = {
  pending: 'open',
  paid: 'confirmed',
  refund_pending: 'confirmed',
  refunded: 'refunded',
  expired: 'cancelled',
} as const satisfies Record<PaymentStatus, OrderStatus>;

export function orderStatusFor(paymentStatus: PaymentStatus): OrderStatus {
  return ORDER_STATUS_BY_PAYMENT_STATUS[paymentStatus];
}

export class InvalidTransitionError extends Error {
  override readonly name = 'InvalidTransitionError';
  constructor(
    readonly from: PaymentStatus,
    readonly to: PaymentStatus,
  ) {
    super(`Invalid payment status transition ${from} → ${to}`);
  }
}

/**
 * The status pair to write for a transition, or an error when it is not allowed. The database
 * enforces the same rule with `UPDATE ... WHERE payment_status = <from>`; zero rows means a lost
 * race and is treated like an invalid transition.
 */
export function transition(
  from: PaymentStatus,
  to: PaymentStatus,
): { paymentStatus: PaymentStatus; orderStatus: OrderStatus } {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
  return { paymentStatus: to, orderStatus: orderStatusFor(to) };
}

export interface OrderTiming {
  paymentStatus: PaymentStatus;
  expiresAt: Date;
}

/** A pending order at or past its expiry time must be expired (by the job, sweeper or a read). */
export function isOverdue(order: OrderTiming, now: Date): boolean {
  return order.paymentStatus === 'pending' && now.getTime() >= order.expiresAt.getTime();
}

/** Actions the UI may offer (tab 2, section 4.6). An overdue order is never payable. */
export function availableActions(order: OrderTiming, now: Date): OrderAction[] {
  switch (order.paymentStatus) {
    case 'pending':
      return isOverdue(order, now) ? [] : ['pay'];
    case 'paid':
      return ['refund'];
    case 'refund_pending':
    case 'refunded':
    case 'expired':
      return [];
  }
}
