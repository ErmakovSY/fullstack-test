// Payment routes: start (or resume) the hosted checkout, and the provider's webhook.
import { endpoints } from '@fena/shared';
import { type FastifyInstance } from 'fastify';
import { type OrdersDeps } from '../services/orders.js';
import { startPayment } from '../services/payments.js';
import { requestRefund } from '../services/refunds.js';
import { handlePaymentWebhook } from '../services/webhooks.js';
import { type AppDeps } from './app.js';
import { route } from './route.js';

export function registerPaymentRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  orders: OrdersDeps,
): void {
  const now = deps.now ?? (() => new Date());

  route(app, 'startPayment', async ({ headers, params, body }) => {
    const result = await startPayment(
      { ...orders, payments: deps.payments, paymentReturnUrl: deps.config.PAYMENT_RETURN_URL },
      {
        email: headers['x-customer-email'],
        orderId: params.orderId,
        idempotencyKey: headers['idempotency-key'],
        testCard: body.testCard,
      },
      now(),
    );
    return { status: result.status, body: result.body };
  });

  route(app, 'requestRefund', async ({ headers, params }) => ({
    status: 202,
    body: await requestRefund(
      orders,
      {
        email: headers['x-customer-email'],
        orderId: params.orderId,
        idempotencyKey: headers['idempotency-key'],
      },
      now(),
    ),
  }));

  // Registered by hand: the signature is checked on the raw body before anything is parsed.
  app.post(endpoints.paymentWebhook.path, async (request, reply) => {
    const signature = request.headers['fena-signature'];
    const result = await handlePaymentWebhook(
      {
        db: deps.db,
        queue: deps.queue,
        webhookSecret: deps.config.PAYMENT_WEBHOOK_SECRET,
        log: request.log,
      },
      request.rawBody,
      typeof signature === 'string' ? signature : undefined,
    );
    if (result.duplicate) request.log.info('duplicate webhook ignored');
    return reply.status(200).send({ received: true });
  });
}
