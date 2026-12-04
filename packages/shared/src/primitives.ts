// Primitive schemas shared by every endpoint.
// Money is always an integer number of minor units (pence, cents): never a float, never a string.
import { z } from 'zod';

/** Every route lives under this prefix. */
export const API_PREFIX = '/api/v1' as const;

/** Header that identifies the customer on order reads and actions (never put the email in a URL). */
export const CUSTOMER_EMAIL_HEADER = 'X-Customer-Email' as const;
/** Header that makes create-order, start-payment and refund requests idempotent. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key' as const;
/** Header echoed on every API response, and included in every error body. */
export const REQUEST_ID_HEADER = 'X-Request-Id' as const;
/** Header for the internal VAT endpoint (checked only when `INTERNAL_API_TOKEN` is set). */
export const INTERNAL_TOKEN_HEADER = 'X-Internal-Token' as const;

export const CURRENCIES = ['GBP', 'EUR'] as const;
export const CurrencySchema = z.enum(CURRENCIES).meta({ id: 'Currency' });
export type Currency = z.infer<typeof CurrencySchema>;

export const COUNTRIES = ['GB', 'IE'] as const;
export const CountrySchema = z
  .enum(COUNTRIES)
  .meta({ id: 'Country', description: 'Delivery country. Orders are supported in GB and IE.' });
export type Country = z.infer<typeof CountrySchema>;

export const PRODUCT_CATEGORIES = ['furniture', 'electronics'] as const;
export const ProductCategorySchema = z.enum(PRODUCT_CATEGORIES).nullable().meta({
  id: 'ProductCategory',
  description:
    'Category of a product or coupon. A null-category coupon discounts every line; a null-category product matches only null-category coupons.',
});
export type ProductCategory = z.infer<typeof ProductCategorySchema>;

/** Largest amount accepted anywhere, in minor units (10 million in major units). */
export const MAX_MINOR_UNITS = 1_000_000_000;

export const MinorUnitsSchema = z.number().int().min(0).max(MAX_MINOR_UNITS).meta({
  id: 'MinorUnits',
  description: 'Amount in integer minor units (pence or cents) of the order currency.',
});
export type MinorUnits = z.infer<typeof MinorUnitsSchema>;

/** VAT rate in basis points: 2000 = 20%. */
export const RateBpsSchema = z
  .number()
  .int()
  .min(0)
  .max(10_000)
  .meta({ id: 'RateBps', description: 'VAT rate in basis points (2000 = 20%).' });

export const MIN_LINE_QUANTITY = 1;
export const MAX_LINE_QUANTITY = 99;
export const MAX_ORDER_LINES = 50;

export const QuantitySchema = z
  .number()
  .int()
  .min(MIN_LINE_QUANTITY)
  .max(MAX_LINE_QUANTITY)
  .meta({ id: 'Quantity', description: 'Units of one product, 1 to 99 per line.' });

/**
 * Customer email. Matched exactly by the API, including letter case, so it is not lowercased or
 * trimmed here: a different case is a different (unknown) customer.
 */
export const EmailSchema = z
  .email()
  .max(254)
  .meta({ id: 'Email', description: 'Customer email, matched exactly (letter case matters).' });

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
export const IdempotencyKeySchema = z.string().regex(IDEMPOTENCY_KEY_PATTERN).meta({
  id: 'IdempotencyKey',
  description:
    'Client-generated key (a UUID is recommended), 8 to 128 characters from A-Z a-z 0-9 . _ : -. Reusing it with a different body is a 409.',
});

export const ProductIdSchema = z.string().min(1).max(64).meta({ id: 'ProductId' });
export const CustomerIdSchema = z.string().min(1).max(64).meta({ id: 'CustomerId' });
export const OrderIdSchema = z.uuid().meta({ id: 'OrderId' });
export const PaymentAttemptIdSchema = z.uuid().meta({ id: 'PaymentAttemptId' });
export const RefundIdSchema = z.uuid().meta({ id: 'RefundId' });

export const CouponCodeSchema = z.string().min(1).max(64).meta({ id: 'CouponCode' });

/** ISO 8601 timestamp with offset, as produced by `Date.prototype.toISOString()`. */
export const DateTimeSchema = z.iso.datetime({ offset: true }).meta({ id: 'DateTime' });
