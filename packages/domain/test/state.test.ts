import { PAYMENT_STATUSES, type PaymentStatus } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { formatOrderNumber } from '../src/order-number.js';
import {
  ORDER_EVENTS,
  ORDER_EVENT_EFFECTS,
  applyCounterEffect,
  couponRedemptionChange,
  countsAgainstUsage,
  decidePaymentFailed,
  decidePaymentSucceeded,
  decideRefundFailed,
  decideRefundSucceeded,
  stockDeltas,
} from '../src/side-effects.js';
import {
  InvalidTransitionError,
  availableActions,
  canTransition,
  isOverdue,
  isTerminal,
  orderStatusFor,
  transition,
} from '../src/state-machine.js';
import { availableQuantity, canReserve, productAvailability, stockLevel } from '../src/stock.js';
import { NOW, ms } from './helpers.js';

describe('payment state machine', () => {
  const allowed = new Set([
    'pending→paid',
    'pending→expired',
    'paid→refund_pending',
    'refund_pending→refunded',
    'refund_pending→paid', // refund failed permanently
  ]);

  it.each(PAYMENT_STATUSES.flatMap((from) => PAYMENT_STATUSES.map((to) => [from, to] as const)))(
    '%s → %s',
    (from, to) => {
      expect(canTransition(from, to)).toBe(allowed.has(`${from}→${to}`));
    },
  );

  it('writes the order status together with the payment status', () => {
    expect(transition('pending', 'paid')).toEqual({
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
    });
    expect(transition('pending', 'expired')).toEqual({
      paymentStatus: 'expired',
      orderStatus: 'cancelled',
    });
    expect(transition('paid', 'refund_pending')).toEqual({
      paymentStatus: 'refund_pending',
      orderStatus: 'confirmed',
    });
    expect(transition('refund_pending', 'refunded')).toEqual({
      paymentStatus: 'refunded',
      orderStatus: 'refunded',
    });
    expect(transition('refund_pending', 'paid')).toEqual({
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
    });
  });

  it('refuses invalid transitions: expired is terminal, no refund before payment', () => {
    expect(() => transition('expired', 'paid')).toThrow(InvalidTransitionError);
    expect(() => transition('pending', 'refund_pending')).toThrow(InvalidTransitionError);
    expect(() => transition('refunded', 'refund_pending')).toThrow(InvalidTransitionError);
    expect(() => transition('paid', 'paid')).toThrow(InvalidTransitionError);
  });

  it('maps every payment status to an order status', () => {
    expect(PAYMENT_STATUSES.map(orderStatusFor)).toEqual([
      'open',
      'confirmed',
      'confirmed',
      'refunded',
      'cancelled',
    ]);
    expect(PAYMENT_STATUSES.filter(isTerminal)).toEqual(['refunded', 'expired']);
  });
});

describe('available actions (tab 2, section 4.6)', () => {
  const order = (paymentStatus: PaymentStatus, expiresAt = ms(60_000)) => ({
    paymentStatus,
    expiresAt,
  });

  it('offers pay while open, refund when paid, nothing otherwise', () => {
    expect(availableActions(order('pending'), NOW)).toEqual(['pay']);
    expect(availableActions(order('paid'), NOW)).toEqual(['refund']);
    expect(availableActions(order('refund_pending'), NOW)).toEqual([]);
    expect(availableActions(order('refunded'), NOW)).toEqual([]);
    expect(availableActions(order('expired'), NOW)).toEqual([]);
  });

  it('never offers pay on an overdue order, even before the expiry job runs', () => {
    expect(isOverdue(order('pending', NOW), NOW)).toBe(true);
    expect(isOverdue(order('pending', ms(1)), NOW)).toBe(false);
    expect(isOverdue(order('paid', ms(-1)), NOW)).toBe(false);
    expect(availableActions(order('pending', NOW), NOW)).toEqual([]);
    expect(availableActions(order('pending', ms(1)), NOW)).toEqual(['pay']);
  });
});

describe('side effects of each event (tab 2, section 5)', () => {
  // The table from the specification, row by row.
  const spec = {
    orderCreated: {
      to: 'pending',
      inStock: 0,
      reserved: 1,
      coupon: 'reserve',
      completed: 0,
      abandoned: 0,
    },
    paymentSucceeded: {
      to: 'paid',
      inStock: -1,
      reserved: -1,
      coupon: 'redeem',
      completed: 1,
      abandoned: 0,
    },
    paymentFailed: { to: null, inStock: 0, reserved: 0, coupon: null, completed: 0, abandoned: 0 },
    orderExpired: {
      to: 'expired',
      inStock: 0,
      reserved: -1,
      coupon: 'release',
      completed: 0,
      abandoned: 1,
    },
    refundRequested: {
      to: 'refund_pending',
      inStock: 0,
      reserved: 0,
      coupon: null,
      completed: 0,
      abandoned: 0,
    },
    refundCompleted: {
      to: 'refunded',
      inStock: 1,
      reserved: 0,
      coupon: 'release',
      completed: -1,
      abandoned: 0,
    },
    refundFailedPermanently: {
      to: 'paid',
      inStock: 0,
      reserved: 0,
      coupon: null,
      completed: 0,
      abandoned: 0,
    },
    latePaymentAutoRefunded: {
      to: null,
      inStock: 0,
      reserved: 0,
      coupon: null,
      completed: 0,
      abandoned: 0,
    },
    duplicatePaymentAutoRefunded: {
      to: null,
      inStock: 0,
      reserved: 0,
      coupon: null,
      completed: 0,
      abandoned: 0,
    },
  } as const;

  it.each(ORDER_EVENTS)('%s matches the specification', (event) => {
    const effect = ORDER_EVENT_EFFECTS[event];
    expect({
      to: effect.to,
      inStock: effect.stock.inStock,
      reserved: effect.stock.reserved,
      coupon: effect.coupon,
      completed: effect.counters.completedOrders,
      abandoned: effect.counters.abandonedOrders,
    }).toEqual(spec[event]);
  });

  it('every status change in the table is a valid state-machine transition', () => {
    for (const event of ORDER_EVENTS) {
      const { from, to } = ORDER_EVENT_EFFECTS[event];
      if (from === null || to === null) continue;
      for (const status of from) expect(canTransition(status, to)).toBe(true);
    }
  });

  it('only a successful payment writes an outbox event; only late and duplicate payments auto-refund', () => {
    expect(ORDER_EVENTS.filter((e) => ORDER_EVENT_EFFECTS[e].outboxEvent === 'OrderPaid')).toEqual([
      'paymentSucceeded',
    ]);
    expect(ORDER_EVENTS.filter((e) => ORDER_EVENT_EFFECTS[e].autoRefund)).toEqual([
      'latePaymentAutoRefunded',
      'duplicatePaymentAutoRefunded',
    ]);
  });

  it('turns the stock signs into per-line deltas', () => {
    expect(stockDeltas('orderCreated', 3)).toEqual({ inStockDelta: 0, reservedDelta: 3 });
    expect(stockDeltas('paymentSucceeded', 3)).toEqual({ inStockDelta: -3, reservedDelta: -3 });
    expect(stockDeltas('orderExpired', 3)).toEqual({ inStockDelta: 0, reservedDelta: -3 });
    expect(stockDeltas('refundCompleted', 3)).toEqual({ inStockDelta: 3, reservedDelta: 0 });
    expect(stockDeltas('latePaymentAutoRefunded', 3)).toEqual({
      inStockDelta: 0,
      reservedDelta: 0,
    });
  });

  it('updates counters, never taking completed orders below zero', () => {
    const counters = { completedOrdersCount: 3, abandonedOrdersCount: 1 };
    expect(applyCounterEffect(counters, 'paymentSucceeded')).toEqual({
      completedOrdersCount: 4,
      abandonedOrdersCount: 1,
    });
    expect(applyCounterEffect(counters, 'orderExpired')).toEqual({
      completedOrdersCount: 3,
      abandonedOrdersCount: 2,
    });
    expect(applyCounterEffect(counters, 'refundCompleted')).toEqual({
      completedOrdersCount: 2,
      abandonedOrdersCount: 1,
    });
    expect(
      applyCounterEffect({ completedOrdersCount: 0, abandonedOrdersCount: 0 }, 'refundCompleted'),
    ).toEqual({ completedOrdersCount: 0, abandonedOrdersCount: 0 });
  });

  it('moves the coupon redemption: reserve, redeem, release from either', () => {
    expect(couponRedemptionChange('orderCreated')).toEqual({ from: null, to: 'reserved' });
    expect(couponRedemptionChange('paymentSucceeded')).toEqual({
      from: ['reserved'],
      to: 'redeemed',
    });
    expect(couponRedemptionChange('orderExpired')).toEqual({
      from: ['reserved', 'redeemed'],
      to: 'released',
    });
    expect(couponRedemptionChange('refundCompleted')?.to).toBe('released');
    expect(couponRedemptionChange('refundFailedPermanently')).toBeNull();
    expect(['reserved', 'redeemed', 'released'].map((s) => countsAgainstUsage(s as never))).toEqual(
      [true, true, false],
    );
  });
});

describe('webhook decisions', () => {
  it('payment succeeded: pays a pending order, refunds a late or duplicate payment', () => {
    expect(decidePaymentSucceeded('pending')).toBe('paymentSucceeded');
    expect(decidePaymentSucceeded('expired')).toBe('latePaymentAutoRefunded');
    expect(decidePaymentSucceeded('paid')).toBe('duplicatePaymentAutoRefunded');
    expect(decidePaymentSucceeded('refund_pending')).toBe('duplicatePaymentAutoRefunded');
    expect(decidePaymentSucceeded('refunded')).toBe('duplicatePaymentAutoRefunded');
  });

  it('payment failed: keeps a pending order pending; ignored otherwise', () => {
    expect(decidePaymentFailed('pending')).toBe('paymentFailed');
    expect(decidePaymentFailed('paid')).toBeNull();
    expect(decidePaymentFailed('expired')).toBeNull();
  });

  it('refund results change the order only for a customer refund that is pending', () => {
    expect(decideRefundSucceeded('customer', 'refund_pending')).toBe('refundCompleted');
    expect(decideRefundSucceeded('customer', 'refunded')).toBeNull(); // duplicate event
    expect(decideRefundSucceeded('automatic', 'expired')).toBeNull();
    expect(decideRefundFailed('customer', 'refund_pending')).toBe('refundFailedPermanently');
    expect(decideRefundFailed('customer', 'paid')).toBeNull();
    expect(decideRefundFailed('automatic', 'paid')).toBeNull();
  });
});

describe('stock rules', () => {
  const stock = (inStock: number, stockReserved: number, allowSellingWhenOutOfStock = false) => ({
    inStock,
    stockReserved,
    allowSellingWhenOutOfStock,
  });

  it('available = on hand − reserved; reserve only what is available unless backorder is allowed', () => {
    expect(availableQuantity(stock(5, 2))).toBe(3);
    expect(canReserve(stock(5, 2), 3)).toBe(true);
    expect(canReserve(stock(5, 2), 4)).toBe(false);
    expect(canReserve(stock(1, 1), 1)).toBe(false); // the last item is already promised
    expect(canReserve(stock(0, 0, true), 10)).toBe(true);
    expect(canReserve(stock(-3, 2, true), 1)).toBe(true); // backordered on hand below zero
  });

  it('shows approximate availability', () => {
    expect(stockLevel(stock(100, 0))).toBe('in_stock');
    expect(stockLevel(stock(6, 0))).toBe('in_stock');
    expect(stockLevel(stock(5, 0))).toBe('low');
    expect(stockLevel(stock(5, 4))).toBe('low');
    expect(stockLevel(stock(5, 5))).toBe('out_of_stock');
    expect(stockLevel(stock(0, 0, true))).toBe('backorder');
  });

  it('a product is purchasable only with a price in the currency and stock or backorder', () => {
    expect(productAvailability(1000, stock(1, 0))).toEqual({
      purchasable: true,
      unavailableReason: null,
    });
    expect(productAvailability(null, stock(1, 0))).toEqual({
      purchasable: false,
      unavailableReason: 'NO_PRICE_IN_CURRENCY',
    });
    expect(productAvailability(1000, stock(0, 0))).toEqual({
      purchasable: false,
      unavailableReason: 'OUT_OF_STOCK',
    });
    expect(productAvailability(1000, stock(0, 0, true)).purchasable).toBe(true);
  });
});

describe('formatOrderNumber', () => {
  it('formats the sequence value as a short reference', () => {
    expect(formatOrderNumber(1)).toBe('FO-000001');
    expect(formatOrderNumber(100_042)).toBe('FO-100042');
    expect(formatOrderNumber(12_345_678)).toBe('FO-12345678');
    expect(() => formatOrderNumber(0)).toThrow();
  });
});
