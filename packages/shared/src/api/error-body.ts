// The error response body. Every non-2xx answer is `{ code, message, requestId, details? }`,
// discriminated on `code`, so a client can switch on the code and get typed details.
import { z } from 'zod';
import { CouponReasonCodeSchema, ERROR_HTTP_STATUS, type ErrorCode } from '../errors.js';
import { OrderStatusSchema, PaymentStatusSchema } from '../enums.js';
import { CouponCodeSchema, ProductIdSchema } from '../primitives.js';
import { OrderPreviewResponseSchema } from './orders.js';

const base = {
  /** Human-readable, safe to log; the UI should map `code` to its own message. */
  message: z.string(),
  /** Same as the X-Request-Id response header; quote it when reporting a problem. */
  requestId: z.string(),
};

const ValidationIssueSchema = z.object({
  /** Where the issue is: ['body', 'lines', 0, 'quantity'], ['headers', 'idempotency-key'], … */
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
});

const OrderStateDetailsSchema = z.object({
  orderStatus: OrderStatusSchema,
  paymentStatus: PaymentStatusSchema,
});

export const LINE_REJECTION_REASONS = ['UNKNOWN_PRODUCT', 'NO_PRICE_IN_CURRENCY'] as const;
export const LineRejectionReasonSchema = z
  .enum(LINE_REJECTION_REASONS)
  .meta({ id: 'LineRejectionReason' });
export type LineRejectionReason = z.infer<typeof LineRejectionReasonSchema>;

const detailed = {
  VALIDATION_ERROR: z.object({ issues: z.array(ValidationIssueSchema) }),
  PRICE_CHANGED: z.object({
    /** The fresh preview: show it to the customer and resubmit with its expectedTotal. */
    preview: OrderPreviewResponseSchema,
  }),
  OUT_OF_STOCK: z.object({ productIds: z.array(ProductIdSchema).min(1) }),
  COUPON_REJECTED: z.object({ couponCode: CouponCodeSchema, reason: CouponReasonCodeSchema }),
  PRODUCT_NOT_PURCHASABLE: z.object({
    products: z
      .array(z.object({ productId: ProductIdSchema, reason: LineRejectionReasonSchema }))
      .min(1),
  }),
  ORDER_NOT_PAYABLE: OrderStateDetailsSchema,
  ORDER_EXPIRED: OrderStateDetailsSchema,
  REFUND_NOT_ALLOWED: OrderStateDetailsSchema,
  RATE_LIMITED: z.object({ retryAfterSeconds: z.number().int().min(0) }),
} as const satisfies Partial<Record<ErrorCode, z.ZodType>>;

type DetailedCode = keyof typeof detailed;
type PlainCode = Exclude<ErrorCode, DetailedCode>;

const detailedVariants = (Object.keys(detailed) as DetailedCode[]).map((code) =>
  z.object({ code: z.literal(code), ...base, details: detailed[code] }),
);
const plainCodes = (Object.keys(ERROR_HTTP_STATUS) as ErrorCode[]).filter(
  (code): code is PlainCode => !(code in detailed),
);
const plainVariant = z.object({ code: z.enum(plainCodes as [PlainCode, ...PlainCode[]]), ...base });

const apiErrorUnion = z.union([plainVariant, ...detailedVariants]).meta({
  id: 'ApiError',
  description:
    'Body of every non-2xx response, discriminated on code; see ErrorCode for HTTP statuses. `details` is present exactly for the codes that carry it.',
});

/** Codes whose error body carries typed `details`. */
export type DetailedErrorCode = keyof typeof detailed;
/** Codes whose error body has no `details`. */
export type PlainErrorCode = Exclude<ErrorCode, DetailedErrorCode>;
export const ERROR_CODES_WITH_DETAILS = Object.keys(detailed) as DetailedErrorCode[];

/** The error response body: `{ code, message, requestId, details? }` (flat, not wrapped). */
export type ApiError =
  | {
      [C in DetailedCode]: {
        code: C;
        message: string;
        requestId: string;
        details: z.infer<(typeof detailed)[C]>;
      };
    }[DetailedCode]
  | { code: PlainCode; message: string; requestId: string };

export type ApiErrorDetails<C extends DetailedCode> = z.infer<(typeof detailed)[C]>;

/** Runtime schema for an error body (typed as the precise `ApiError` union). */
export const ApiErrorSchema = apiErrorUnion as unknown as z.ZodType<ApiError>;

/** True when `body` is a valid error body; narrows to the precise union. */
export function isApiErrorResponse(body: unknown): body is ApiError {
  return apiErrorUnion.safeParse(body).success;
}

/** Builds an error body (used by the API's error handler and by frontend mocks). */
export function apiError<C extends DetailedCode>(
  code: C,
  message: string,
  details: ApiErrorDetails<C>,
  requestId?: string,
): ApiError;
export function apiError(code: PlainCode, message: string, requestId?: string): ApiError;
export function apiError(
  code: ErrorCode,
  message: string,
  detailsOrRequestId?: unknown,
  requestId?: string,
): ApiError {
  if (code in detailed) {
    return {
      code,
      message,
      requestId: requestId ?? 'unknown',
      details: detailsOrRequestId,
    } as ApiError;
  }
  const id = typeof detailsOrRequestId === 'string' ? detailsOrRequestId : 'unknown';
  return { code, message, requestId: id } as ApiError;
}
