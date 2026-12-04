// Request header schemas. Keys are lowercase because Node (and Fastify) lowercase header names.
import { z } from 'zod';
import { EmailSchema, IdempotencyKeySchema } from '../primitives.js';

export const CustomerHeadersSchema = z.object({ 'x-customer-email': EmailSchema });
export type CustomerHeaders = z.infer<typeof CustomerHeadersSchema>;

export const IdempotencyHeadersSchema = z.object({ 'idempotency-key': IdempotencyKeySchema });
export type IdempotencyHeaders = z.infer<typeof IdempotencyHeadersSchema>;

export const CustomerIdempotentHeadersSchema = CustomerHeadersSchema.extend(
  IdempotencyHeadersSchema.shape,
);
export type CustomerIdempotentHeaders = z.infer<typeof CustomerIdempotentHeadersSchema>;

export const InternalHeadersSchema = z.object({ 'x-internal-token': z.string().optional() });

export const WebhookHeadersSchema = z.object({ 'fena-signature': z.string().min(1) });
