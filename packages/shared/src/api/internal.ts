// PUT /internal/vat-rates, GET /health, GET /ready: operational endpoints, not used by the web app.
import { z } from 'zod';
import { TaxCategorySchema } from '../enums.js';
import { CountrySchema, DateTimeSchema, RateBpsSchema } from '../primitives.js';

export const VatRateSchema = z
  .object({
    country: CountrySchema,
    taxCategory: TaxCategorySchema,
    rateBps: RateBpsSchema,
    /** Inclusive start. A future date schedules a change. */
    validFrom: DateTimeSchema,
    /** Exclusive end; null = open-ended. */
    validTo: DateTimeSchema.nullable(),
  })
  .refine(
    (rate) => rate.validTo === null || Date.parse(rate.validTo) > Date.parse(rate.validFrom),
    {
      message: 'validTo must be after validFrom',
      path: ['validTo'],
    },
  )
  .meta({ id: 'VatRate' });
export type VatRate = z.infer<typeof VatRateSchema>;

export const UpdateVatRatesRequestSchema = z
  .object({
    /** Rows are upserted by (country, taxCategory, validFrom); the VAT cache is cleared. */
    rates: z.array(VatRateSchema).min(1).max(100),
  })
  .meta({ id: 'UpdateVatRatesRequest' });
export type UpdateVatRatesRequest = z.infer<typeof UpdateVatRatesRequestSchema>;

export const UpdateVatRatesResponseSchema = z
  .object({ upserted: z.number().int().min(0), rates: z.array(VatRateSchema) })
  .meta({ id: 'UpdateVatRatesResponse' });
export type UpdateVatRatesResponse = z.infer<typeof UpdateVatRatesResponseSchema>;

export const HealthResponseSchema = z.object({ status: z.literal('ok') }).meta({ id: 'Health' });
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const DependencyCheckSchema = z.enum(['up', 'down']);
export const ReadinessResponseSchema = z
  .object({
    status: z.enum(['ready', 'not_ready']),
    checks: z.object({
      database: DependencyCheckSchema,
      redisCache: DependencyCheckSchema,
      redisQueue: DependencyCheckSchema,
    }),
  })
  .meta({ id: 'Readiness' });
export type ReadinessResponse = z.infer<typeof ReadinessResponseSchema>;
