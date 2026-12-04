// GET /products and GET /products/:productId: public, cacheable, no personal data.
import { z } from 'zod';
import { ProductUnavailableReasonSchema } from '../errors.js';
import { StockLevelSchema, TaxCategorySchema } from '../enums.js';
import {
  CountrySchema,
  CurrencySchema,
  MinorUnitsSchema,
  ProductCategorySchema,
  ProductIdSchema,
  RateBpsSchema,
} from '../primitives.js';

export const ProductListQuerySchema = z.object({
  currency: CurrencySchema,
  deliveryCountry: CountrySchema,
});
export type ProductListQuery = z.infer<typeof ProductListQuerySchema>;

export const ProductParamsSchema = z.object({ productId: ProductIdSchema });
export type ProductParams = z.infer<typeof ProductParamsSchema>;

export const ProductSchema = z
  .object({
    id: ProductIdSchema,
    name: z.string(),
    shortDescription: z.string(),
    category: ProductCategorySchema,
    taxCategory: TaxCategorySchema,
    /** Net unit price in the requested currency; null when the product is not sold in it. */
    unitNetMinor: MinorUnitsSchema.nullable(),
    /** VAT rate for the requested delivery country and this product's tax category. */
    vatRateBps: RateBpsSchema,
    /** Unit price including VAT for the delivery country, an estimate for display. */
    unitGrossEstimateMinor: MinorUnitsSchema.nullable(),
    stockLevel: StockLevelSchema,
    /** True when the product has a price in this currency and can be ordered now. */
    purchasable: z.boolean(),
    unavailableReason: ProductUnavailableReasonSchema.nullable(),
  })
  .meta({ id: 'Product' });
export type Product = z.infer<typeof ProductSchema>;

export const ProductListResponseSchema = z
  .object({
    currency: CurrencySchema,
    deliveryCountry: CountrySchema,
    items: z.array(ProductSchema),
  })
  .meta({ id: 'ProductListResponse' });
export type ProductListResponse = z.infer<typeof ProductListResponseSchema>;
