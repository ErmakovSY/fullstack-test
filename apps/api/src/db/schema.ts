// Database schema (tab 4, section 3). Money is bigint minor units (read as JS numbers, always
// within the safe-integer range enforced by the API schemas); every timestamp is timestamptz.
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const money = (name: string) => bigint(name, { mode: 'number' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);

// ------------------------------------------------------------------------------------------
// Existing tables (seeded, extended)
// ------------------------------------------------------------------------------------------

export const customers = pgTable(
  'customers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** Matched exactly (case-sensitive text equality). */
    email: text('email').notNull(),
    deliveryCountry: text('delivery_country').notNull(),
    orderCurrency: text('order_currency').notNull(),
    completedOrdersCount: integer('completed_orders_count').notNull().default(0),
    abandonedOrdersCount: integer('abandoned_orders_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('customers_email_key').on(t.email),
    check('customers_delivery_country_check', inList('delivery_country', ['GB', 'IE'])),
    check('customers_order_currency_check', inList('order_currency', ['GBP', 'EUR'])),
    check(
      'customers_counters_check',
      sql`completed_orders_count >= 0 AND abandoned_orders_count >= 0`,
    ),
  ],
);

export const products = pgTable(
  'products',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    shortDescription: text('short_description').notNull(),
    /** On hand. May go below zero when backorder is allowed. */
    inStock: integer('in_stock').notNull(),
    /** Units promised to unpaid orders. Available = in_stock − stock_reserved. */
    stockReserved: integer('stock_reserved').notNull().default(0),
    allowSellingWhenOutOfStock: boolean('allow_selling_when_out_of_stock').notNull(),
    category: text('category'),
    priceGbpMinor: money('price_gbp_minor'),
    priceEurMinor: money('price_eur_minor'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('products_stock_reserved_check', sql`${t.stockReserved} >= 0`),
    check(
      'products_prices_check',
      sql`coalesce(price_gbp_minor, 0) >= 0 AND coalesce(price_eur_minor, 0) >= 0`,
    ),
  ],
);

export const coupons = pgTable(
  'coupons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    code: text('code').notNull(),
    expired: boolean('expired').notNull().default(false),
    /** Stored as provided; values outside 1–100 are rejected at evaluation (INVALID_COUPON). */
    discountPercentage: doublePrecision('discount_percentage').notNull(),
    category: text('category'),
    maxUses: integer('max_uses').notNull().default(1),
    minSubtotalMinor: money('min_subtotal_minor'),
    maxDiscountMinor: money('max_discount_minor'),
    validFrom: ts('valid_from'),
    validUntil: ts('valid_until'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('coupons_customer_code_key').on(t.customerId, t.code)],
);

// ------------------------------------------------------------------------------------------
// Tables owned by the Orders module
// ------------------------------------------------------------------------------------------

export const orderNumberSeq = pgSequence('order_number_seq', { startWith: 100001 });

export const ORDER_STATUS_BY_PAYMENT_SQL = sql.raw(
  `(payment_status = 'pending' AND order_status = 'open') OR ` +
    `(payment_status IN ('paid', 'refund_pending') AND order_status = 'confirmed') OR ` +
    `(payment_status = 'refunded' AND order_status = 'refunded') OR ` +
    `(payment_status = 'expired' AND order_status = 'cancelled')`,
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderNumber: text('order_number').notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    email: text('email').notNull(),
    currency: text('currency').notNull(),
    deliveryCountry: text('delivery_country').notNull(),
    couponId: uuid('coupon_id').references(() => coupons.id),
    couponCode: text('coupon_code'),
    couponDiscountPercentage: doublePrecision('coupon_discount_percentage'),
    couponCategory: text('coupon_category'),
    subtotalNet: money('subtotal_net').notNull(),
    discountTotal: money('discount_total').notNull(),
    vatTotal: money('vat_total').notNull(),
    total: money('total').notNull(),
    orderStatus: text('order_status').notNull(),
    paymentStatus: text('payment_status').notNull(),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
    paidAt: ts('paid_at'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
  },
  (t) => [
    uniqueIndex('orders_order_number_key').on(t.orderNumber),
    uniqueIndex('orders_idempotency_key_key').on(t.idempotencyKey),
    index('orders_customer_created_idx').on(t.customerId, t.createdAt.desc(), t.id.desc()),
    index('orders_payment_status_expires_idx').on(t.paymentStatus, t.expiresAt),
    check(
      'orders_payment_status_check',
      inList('payment_status', ['pending', 'paid', 'refund_pending', 'refunded', 'expired']),
    ),
    check('orders_status_pair_check', ORDER_STATUS_BY_PAYMENT_SQL),
    check('orders_currency_check', inList('currency', ['GBP', 'EUR'])),
    check('orders_delivery_country_check', inList('delivery_country', ['GB', 'IE'])),
    check(
      'orders_totals_check',
      sql`total = subtotal_net - discount_total + vat_total AND total >= 0`,
    ),
  ],
);

export const orderLines = pgTable(
  'order_lines',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    lineNo: integer('line_no').notNull(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    name: text('name').notNull(),
    category: text('category'),
    unitNetMinor: money('unit_net_minor').notNull(),
    quantity: integer('quantity').notNull(),
    lineNetMinor: money('line_net_minor').notNull(),
    discountMinor: money('discount_minor').notNull(),
    discountedNetMinor: money('discounted_net_minor').notNull(),
    vatRateBps: integer('vat_rate_bps').notNull(),
    vatMinor: money('vat_minor').notNull(),
    lineTotalMinor: money('line_total_minor').notNull(),
    taxCategory: text('tax_category').notNull(),
    vatRateSource: text('vat_rate_source').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.productId] }),
    check('order_lines_quantity_check', sql`quantity BETWEEN 1 AND 99`),
  ],
);

export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    idempotencyKey: text('idempotency_key').notNull(),
    providerIntentId: text('provider_intent_id'),
    checkoutUrl: text('checkout_url'),
    amount: money('amount').notNull(),
    status: text('status').notNull(),
    failureReason: text('failure_reason'),
    needsRefund: boolean('needs_refund').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payment_attempts_idempotency_key_key').on(t.idempotencyKey),
    uniqueIndex('payment_attempts_provider_intent_key').on(t.providerIntentId),
    // At most one open checkout per order: prevents a double charge from two tabs.
    uniqueIndex('payment_attempts_one_open_per_order')
      .on(t.orderId)
      .where(sql`status IN ('open', 'processing')`),
    index('payment_attempts_order_idx').on(t.orderId, t.createdAt),
    index('payment_attempts_unsettled_idx')
      .on(t.updatedAt)
      .where(sql`status IN ('open', 'processing')`),
    check(
      'payment_attempts_status_check',
      inList('status', ['open', 'processing', 'succeeded', 'failed', 'canceled']),
    ),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    paymentAttemptId: uuid('payment_attempt_id')
      .notNull()
      .references(() => paymentAttempts.id),
    kind: text('kind').notNull(),
    amount: money('amount').notNull(),
    status: text('status').notNull(),
    failureReason: text('failure_reason'),
    providerRefundId: text('provider_refund_id'),
    idempotencyKey: text('idempotency_key'),
    createdAt: createdAt(),
    processedAt: ts('processed_at'),
  },
  (t) => [
    // One active (not failed) refund per paid attempt; a new one is allowed after a failure.
    uniqueIndex('refunds_one_active_per_attempt')
      .on(t.paymentAttemptId)
      .where(sql`status <> 'failed'`),
    uniqueIndex('refunds_provider_refund_key').on(t.providerRefundId),
    uniqueIndex('refunds_idempotency_key_key').on(t.idempotencyKey),
    index('refunds_order_idx').on(t.orderId, t.createdAt),
    check('refunds_kind_check', inList('kind', ['customer', 'automatic'])),
    check('refunds_status_check', inList('status', ['pending', 'succeeded', 'failed'])),
  ],
);

export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => orders.id),
    couponId: uuid('coupon_id')
      .notNull()
      .references(() => coupons.id),
    status: text('status').notNull(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('coupon_redemptions_active_idx')
      .on(t.couponId)
      .where(sql`status IN ('reserved', 'redeemed')`),
    check(
      'coupon_redemptions_status_check',
      inList('status', ['reserved', 'redeemed', 'released']),
    ),
  ],
);

export const vatRates = pgTable(
  'vat_rates',
  {
    id: serial('id').primaryKey(),
    country: text('country').notNull(),
    taxCategory: text('tax_category').notNull(),
    rateBps: integer('rate_bps').notNull(),
    validFrom: ts('valid_from').notNull(),
    validTo: ts('valid_to'),
  },
  (t) => [
    uniqueIndex('vat_rates_country_category_from_key').on(t.country, t.taxCategory, t.validFrom),
    check('vat_rates_rate_check', sql`rate_bps BETWEEN 0 AND 10000`),
    check('vat_rates_category_check', inList('tax_category', ['standard', 'reduced', 'zero'])),
    check('vat_rates_window_check', sql`valid_to IS NULL OR valid_to > valid_from`),
  ],
);

export const productTaxCategories = pgTable(
  'product_tax_categories',
  {
    productId: text('product_id')
      .primaryKey()
      .references(() => products.id),
    taxCategory: text('tax_category').notNull(),
  },
  () => [
    check('product_tax_categories_check', inList('tax_category', ['standard', 'reduced', 'zero'])),
  ],
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
    publishedAt: ts('published_at'),
  },
  (t) => [
    index('outbox_events_unpublished_idx')
      .on(t.id)
      .where(sql`published_at IS NULL`),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    type: text('type').notNull(),
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    providerMessageId: text('provider_message_id'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notifications_order_type_key').on(t.orderId, t.type),
    check('notifications_status_check', inList('status', ['pending', 'sent', 'failed'])),
  ],
);

export const webhookEvents = pgTable('webhook_events', {
  providerEventId: text('provider_event_id').primaryKey(),
  type: text('type').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
  processedAt: ts('processed_at'),
});
