// POST /customers/lookup: the start screen checks the email and gets the profile and coupons.
import { z } from 'zod';
import { CouponReasonCodeSchema } from '../errors.js';
import {
  CountrySchema,
  CouponCodeSchema,
  CurrencySchema,
  CustomerIdSchema,
  DateTimeSchema,
  EmailSchema,
  MinorUnitsSchema,
  ProductCategorySchema,
} from '../primitives.js';

export const CustomerLookupRequestSchema = z
  .object({ email: EmailSchema })
  .meta({ id: 'CustomerLookupRequest' });
export type CustomerLookupRequest = z.infer<typeof CustomerLookupRequestSchema>;

export const CustomerSchema = z
  .object({
    id: CustomerIdSchema,
    name: z.string(),
    email: EmailSchema,
    /** Default delivery country; the customer may pick the other one per order. */
    deliveryCountry: CountrySchema,
    /** Fixed order currency for this customer. */
    orderCurrency: CurrencySchema,
  })
  .meta({ id: 'Customer' });
export type Customer = z.infer<typeof CustomerSchema>;

export const CouponSchema = z
  .object({
    code: CouponCodeSchema,
    /** Percentage off eligible lines, 1 to 100 (may have up to two decimals). */
    discountPercentage: z.number(),
    category: ProductCategorySchema,
    expired: z.boolean(),
    validFrom: DateTimeSchema.nullable(),
    validUntil: DateTimeSchema.nullable(),
    minSubtotalMinor: MinorUnitsSchema.nullable(),
    maxDiscountMinor: MinorUnitsSchema.nullable(),
    maxUses: z.number().int().min(1),
    /** maxUses minus reserved and redeemed uses, never below 0. */
    usesRemaining: z.number().int().min(0),
    /**
     * Basket-independent reason the coupon cannot be used now (INVALID_COUPON, EXPIRED,
     * NOT_STARTED, USAGE_LIMIT_REACHED, COUPON_RESERVED), or null. Basket-dependent checks are in the preview.
     */
    unavailableReason: CouponReasonCodeSchema.nullable(),
  })
  .meta({ id: 'Coupon' });
export type Coupon = z.infer<typeof CouponSchema>;

export const CustomerLookupResponseSchema = z
  .object({
    customer: CustomerSchema,
    coupons: z.array(CouponSchema),
  })
  .meta({ id: 'CustomerLookupResponse' });
export type CustomerLookupResponse = z.infer<typeof CustomerLookupResponseSchema>;
