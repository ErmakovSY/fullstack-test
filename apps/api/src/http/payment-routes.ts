// Payment routes (start payment, webhooks): added in step B5.
import { type FastifyInstance } from 'fastify';
import { type OrdersDeps } from '../services/orders.js';
import { type AppDeps } from './app.js';

export function registerPaymentRoutes(
  _app: FastifyInstance,
  _deps: AppDeps,
  _orders: OrdersDeps,
): void {
  // Filled in by B5.
}
