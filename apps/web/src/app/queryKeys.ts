import { type Country, type Currency, type OrderPreviewRequest } from '@fena/shared';

/**
 * Query keys. Customer-scoped keys start with the email, so one customer's cached data can never
 * be served to another (the cache is also cleared when switching customer).
 */
export const queryKeys = {
  products: (currency: Currency, deliveryCountry: Country) =>
    ['products', currency, deliveryCountry] as const,
  preview: (request: OrderPreviewRequest) => ['preview', request.email, request] as const,
  orders: (email: string) => ['orders', email] as const,
  order: (email: string, orderId: string) => ['order', email, orderId] as const,
};
