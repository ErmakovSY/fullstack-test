/**
 * How the web app reads API responses: the @fena/shared contract, strict everywhere except for
 * the coupon reason codes, which the app only displays.
 *
 * A newer API may add a reason code (as it did with COUPON_RESERVED) while a tab still runs the
 * previous bundle. Failing the whole customer lookup or preview over a code that is only turned
 * into a sentence would lock that customer out, so here an unknown reason code parses as
 * UNKNOWN_COUPON_REASON and is shown with a generic message. Any other drift still fails the
 * parse (INVALID_RESPONSE). The API and its OpenAPI document stay strict.
 */
import {
  COUPON_REASON_CODES,
  CouponApplicationSchema,
  type CouponReasonCode,
  CouponOptionSchema,
  CouponSchema,
  CustomerLookupResponseSchema,
  type EndpointName,
  type EndpointResponse,
  OrderPreviewResponseSchema,
} from '@fena/shared';
import { z } from 'zod';

/** A coupon reason code this bundle does not know yet. */
export const UNKNOWN_COUPON_REASON = 'UNKNOWN';
export type CouponReason = CouponReasonCode | typeof UNKNOWN_COUPON_REASON;

export function isKnownCouponReason(value: string): value is CouponReasonCode {
  return (COUPON_REASON_CODES as readonly string[]).includes(value);
}

/** Any string: a known code as is, anything else as UNKNOWN_COUPON_REASON. */
export const CouponReasonSchema = z
  .string()
  .transform((value): CouponReason => (isKnownCouponReason(value) ? value : UNKNOWN_COUPON_REASON));

export const ClientCouponSchema = CouponSchema.extend({
  unavailableReason: CouponReasonSchema.nullable(),
});
export type ClientCoupon = z.output<typeof ClientCouponSchema>;

export const ClientCustomerLookupResponseSchema = CustomerLookupResponseSchema.extend({
  coupons: z.array(ClientCouponSchema),
});
export type ClientCustomerLookupResponse = z.output<typeof ClientCustomerLookupResponseSchema>;

export const ClientCouponApplicationSchema = CouponApplicationSchema.extend({
  reason: CouponReasonSchema.nullable(),
});
export type ClientCouponApplication = z.output<typeof ClientCouponApplicationSchema>;

export const ClientCouponOptionSchema = CouponOptionSchema.extend({
  reason: CouponReasonSchema.nullable(),
});
export type ClientCouponOption = z.output<typeof ClientCouponOptionSchema>;

export const ClientOrderPreviewResponseSchema = OrderPreviewResponseSchema.extend({
  coupon: ClientCouponApplicationSchema.nullable(),
  couponOptions: z.array(ClientCouponOptionSchema),
});
export type ClientOrderPreviewResponse = z.output<typeof ClientOrderPreviewResponseSchema>;

/** Endpoints whose success body the web app reads with a lenient schema. */
export const CLIENT_RESPONSE_SCHEMAS = {
  lookupCustomer: ClientCustomerLookupResponseSchema,
  previewOrder: ClientOrderPreviewResponseSchema,
} as const;
type LenientEndpoint = keyof typeof CLIENT_RESPONSE_SCHEMAS;

/** The success body as the web app sees it. */
export type ClientResponse<N extends EndpointName> = N extends LenientEndpoint
  ? z.output<(typeof CLIENT_RESPONSE_SCHEMAS)[N]>
  : EndpointResponse<N>;
