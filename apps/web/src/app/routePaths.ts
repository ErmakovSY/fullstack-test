/** UI routes. Customer data (the email) is never part of a path or query string. */
export const routePaths = {
  start: '/',
  products: '/products',
  cart: '/cart',
  orders: '/orders',
  order: (orderId: string) => `/orders/${encodeURIComponent(orderId)}`,
} as const;
