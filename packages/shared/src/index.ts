// @fena/shared: the API contract shared by the API, the worker and the web app.
// Zod schemas (runtime validation) and their inferred types, status enums, error and reason
// codes, header names, the endpoint registry, and the OpenAPI generator. No I/O.
export * from './primitives.js';
export * from './enums.js';
export * from './errors.js';
export * from './lines.js';
export * from './api/catalog.js';
export * from './api/customers.js';
export * from './api/orders.js';
export * from './api/payments.js';
export * from './api/internal.js';
export * from './api/webhooks.js';
export * from './api/headers.js';
export * from './api/error-body.js';
export * from './endpoints.js';
export * from './openapi.js';
export * from './examples.js';
