import { type Order } from '@fena/shared';

/** Quantity and coupon changes are previewed once the customer pauses for this long. */
export const PREVIEW_DEBOUNCE_MS = 250;

/** Orders per page in the list. */
export const ORDERS_PAGE_SIZE = 10;

/** Poll interval while an order waits for a webhook or a job (payment, expiry, refund). */
export const ORDER_POLL_MS = 3_000;

/** Faster polling right after the customer returns from the hosted checkout. */
export const CHECKOUT_RETURN_POLL_MS = 1_000;

/** Pending (awaiting payment or expiry) and refund_pending orders change without the customer. */
export function shouldPoll(order: Pick<Order, 'paymentStatus'> | undefined): boolean {
  return order?.paymentStatus === 'pending' || order?.paymentStatus === 'refund_pending';
}
