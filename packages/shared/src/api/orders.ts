// Orders: preview, create, list, detail.
import { z } from 'zod';
import { CouponReasonCodeSchema } from '../errors.js';
import {
  OrderActionSchema,
  OrderStatusSchema,
  PaymentAttemptStatusSchema,
  PaymentStatusSchema,
  RefundStatusSchema,
  TaxCategorySchema,
} from '../enums.js';
import { overQuantityProducts } from '../lines.js';
import {
  CountrySchema,
  CouponCodeSchema,
  CurrencySchema,
  DateTimeSchema,
  EmailSchema,
  MAX_LINE_QUANTITY,
  MAX_ORDER_LINES,
  MinorUnitsSchema,
  OrderIdSchema,
  PaymentAttemptIdSchema,
  ProductCategorySchema,
  ProductIdSchema,
  QuantitySchema,
  RateBpsSchema,
  RefundIdSchema,
} from '../primitives.js';

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

export const OrderLineRequestSchema = z
  .object({ productId: ProductIdSchema, quantity: QuantitySchema })
  .meta({ id: 'OrderLineRequest' });
export type OrderLineRequest = z.infer<typeof OrderLineRequestSchema>;

const LinesSchema = z
  .array(OrderLineRequestSchema)
  .min(1)
  .max(MAX_ORDER_LINES)
  .superRefine((lines, ctx) => {
    for (const productId of overQuantityProducts(lines)) {
      ctx.addIssue({
        code: 'custom',
        message: `Merged quantity for product ${productId} is above ${MAX_LINE_QUANTITY}`,
      });
    }
  });

const orderInputShape = {
  email: EmailSchema,
  /** Repeated lines for the same product are merged; merged quantity must be 1 to 99. */
  lines: LinesSchema,
  /** One coupon per order. Omit or null for none. */
  couponCode: CouponCodeSchema.nullable().optional(),
  /** GB or IE; defaults to the customer's profile country. */
  deliveryCountry: CountrySchema.optional(),
};

export const OrderPreviewRequestSchema = z
  .object(orderInputShape)
  .meta({ id: 'OrderPreviewRequest' });
export type OrderPreviewRequest = z.infer<typeof OrderPreviewRequestSchema>;

export const CreateOrderRequestSchema = z
  .object({
    ...orderInputShape,
    /** `expectedTotal` from the preview the customer reviewed. A different total is a 409 PRICE_CHANGED. */
    expectedTotal: MinorUnitsSchema,
  })
  .meta({ id: 'CreateOrderRequest' });
export type CreateOrderRequest = z.infer<typeof CreateOrderRequestSchema>;

export const OrderParamsSchema = z.object({ orderId: OrderIdSchema });
export type OrderParams = z.infer<typeof OrderParamsSchema>;

export const ORDER_LIST_DEFAULT_LIMIT = 20;
export const ORDER_LIST_MAX_LIMIT = 50;

export const OrderListQuerySchema = z.object({
  /** Opaque cursor from the previous page's `nextCursor`. */
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(ORDER_LIST_MAX_LIMIT).default(ORDER_LIST_DEFAULT_LIMIT),
});
export type OrderListQuery = z.infer<typeof OrderListQuerySchema>;

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

/** One priced line: the same shape for the preview and the stored order (a snapshot). */
export const OrderLineSchema = z
  .object({
    productId: ProductIdSchema,
    name: z.string(),
    category: ProductCategorySchema,
    quantity: QuantitySchema,
    unitNetMinor: MinorUnitsSchema,
    /** unitNetMinor × quantity. */
    lineNetMinor: MinorUnitsSchema,
    /** This line's share of the coupon discount (largest-remainder allocation). */
    discountMinor: MinorUnitsSchema,
    /** lineNetMinor − discountMinor. */
    discountedNetMinor: MinorUnitsSchema,
    taxCategory: TaxCategorySchema,
    vatRateBps: RateBpsSchema,
    /** discountedNetMinor × vatRateBps / 10 000, rounded half-up. */
    vatMinor: MinorUnitsSchema,
    /** discountedNetMinor + vatMinor. */
    lineTotalMinor: MinorUnitsSchema,
  })
  .meta({ id: 'OrderLine' });
export type OrderLine = z.infer<typeof OrderLineSchema>;

export const OrderTotalsSchema = z
  .object({
    subtotalNetMinor: MinorUnitsSchema,
    discountTotalMinor: MinorUnitsSchema,
    vatTotalMinor: MinorUnitsSchema,
    /** Amount payable: subtotalNet − discountTotal + vatTotal, the sum of the line totals. */
    totalMinor: MinorUnitsSchema,
  })
  .meta({ id: 'OrderTotals' });
export type OrderTotals = z.infer<typeof OrderTotalsSchema>;

/** Result of the requested coupon on this basket. */
export const CouponApplicationSchema = z
  .object({
    code: CouponCodeSchema,
    status: z.enum(['applied', 'rejected']),
    /** Set when rejected. */
    reason: CouponReasonCodeSchema.nullable(),
    /** Total discount; 0 when rejected. */
    discountMinor: MinorUnitsSchema,
  })
  .meta({ id: 'CouponApplication' });
export type CouponApplication = z.infer<typeof CouponApplicationSchema>;

/** How each of the customer's coupons would apply to this basket, for the coupon selector. */
export const CouponOptionSchema = z
  .object({
    code: CouponCodeSchema,
    eligible: z.boolean(),
    reason: CouponReasonCodeSchema.nullable(),
    /** Discount this coupon would give on this basket; 0 when not eligible. */
    discountMinor: MinorUnitsSchema,
  })
  .meta({ id: 'CouponOption' });
export type CouponOption = z.infer<typeof CouponOptionSchema>;

export const PreviewLineSchema = OrderLineSchema.extend({
  /** Not enough available stock and backorder not allowed: creating the order would be a 409. */
  insufficientStock: z.boolean(),
}).meta({ id: 'PreviewLine' });
export type PreviewLine = z.infer<typeof PreviewLineSchema>;

export const OrderPreviewResponseSchema = z
  .object({
    currency: CurrencySchema,
    deliveryCountry: CountrySchema,
    /** Merged lines, in the order products first appear in the request. */
    lines: z.array(PreviewLineSchema),
    totals: OrderTotalsSchema,
    /**
     * The requested coupon's result, or null when none was requested. A rejected coupon does not
     * fail the preview: totals are then computed without it.
     */
    coupon: CouponApplicationSchema.nullable(),
    couponOptions: z.array(CouponOptionSchema),
    /** Send this back as `expectedTotal` when creating the order. Equal to totals.totalMinor. */
    expectedTotal: MinorUnitsSchema,
  })
  .meta({ id: 'OrderPreviewResponse' });
export type OrderPreviewResponse = z.infer<typeof OrderPreviewResponseSchema>;

export const PaymentAttemptSchema = z
  .object({
    id: PaymentAttemptIdSchema,
    status: PaymentAttemptStatusSchema,
    amountMinor: MinorUnitsSchema,
    /** Provider decline code for a failed attempt, e.g. card_declined, insufficient_funds. */
    failureReason: z.string().nullable(),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
  })
  .meta({ id: 'PaymentAttempt' });
export type PaymentAttempt = z.infer<typeof PaymentAttemptSchema>;

export const RefundSchema = z
  .object({
    id: RefundIdSchema,
    status: RefundStatusSchema,
    amountMinor: MinorUnitsSchema,
    /** Provider reason for a permanently failed refund. */
    failureReason: z.string().nullable(),
    createdAt: DateTimeSchema,
    processedAt: DateTimeSchema.nullable(),
  })
  .meta({ id: 'Refund' });
export type Refund = z.infer<typeof RefundSchema>;

export const AppliedCouponSchema = z
  .object({
    code: CouponCodeSchema,
    discountPercentage: z.number(),
    category: ProductCategorySchema,
  })
  .meta({ id: 'AppliedCoupon' });
export type AppliedCoupon = z.infer<typeof AppliedCouponSchema>;

export const OrderSchema = z
  .object({
    id: OrderIdSchema,
    /** Short reference for the UI and the email, e.g. FO-100042. */
    orderNumber: z.string(),
    currency: CurrencySchema,
    deliveryCountry: CountrySchema,
    orderStatus: OrderStatusSchema,
    paymentStatus: PaymentStatusSchema,
    coupon: AppliedCouponSchema.nullable(),
    lines: z.array(OrderLineSchema),
    totals: OrderTotalsSchema,
    createdAt: DateTimeSchema,
    /** Unpaid orders expire at this time (server decides; a countdown is cosmetic). */
    expiresAt: DateTimeSchema,
    paidAt: DateTimeSchema.nullable(),
    /** Most recent payment attempt, so the UI can show "declined, try again". */
    lastPaymentAttempt: PaymentAttemptSchema.nullable(),
    /** Most recent customer refund (pending, succeeded or failed with a reason), or null. */
    refund: RefundSchema.nullable(),
    /**
     * Most recent automatic refund of a payment the order could not accept (it succeeded after
     * the order expired, or the order was already paid), or null. Lets the UI explain the charge.
     */
    automaticRefund: RefundSchema.nullable(),
    availableActions: z.array(OrderActionSchema),
  })
  .meta({ id: 'Order' });
export type Order = z.infer<typeof OrderSchema>;

export const OrderSummarySchema = z
  .object({
    id: OrderIdSchema,
    orderNumber: z.string(),
    currency: CurrencySchema,
    orderStatus: OrderStatusSchema,
    paymentStatus: PaymentStatusSchema,
    totalMinor: MinorUnitsSchema,
    /** Sum of the line quantities. */
    itemCount: z.number().int().min(1),
    createdAt: DateTimeSchema,
    expiresAt: DateTimeSchema,
  })
  .meta({ id: 'OrderSummary' });
export type OrderSummary = z.infer<typeof OrderSummarySchema>;

export const OrderListResponseSchema = z
  .object({
    /** Newest first. */
    items: z.array(OrderSummarySchema),
    /** Pass as `cursor` for the next page; null on the last page. */
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'OrderListResponse' });
export type OrderListResponse = z.infer<typeof OrderListResponseSchema>;
