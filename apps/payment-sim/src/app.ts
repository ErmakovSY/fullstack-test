// HTTP API of the payment simulator (Stripe-style). See tab 3, section 6.
import { createHash, randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { checkoutPage, resultPage, returnLink, threeDSecurePage } from './checkout-page.js';
import {
  SimError,
  type Simulator,
  TEST_CARDS,
  type TestCard,
  cardByNumber,
  intentObject,
  refundObject,
} from './simulator.js';
import { type Account, type Faults } from './store.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const CreateIntentBody = z.object({
  amount: z.number().int().min(1),
  currency: z.string().regex(/^[a-zA-Z]{3}$/),
  /** Unix seconds. */
  expires_at: z.number().int(),
  metadata: z.record(z.string(), z.string()).default({}),
  return_url: z.url().nullable().optional(),
});

const CreateRefundBody = z.object({
  payment_intent: z.string().min(1),
  amount: z.number().int().min(1).optional(),
});

const AccountBody = z.object({
  apiKey: z.string().min(8).max(200),
  webhookUrl: z.url().nullable(),
  webhookSecret: z.string().min(8).optional(),
});

const FaultsBody = z.object({
  latencyMs: z.number().int().min(0).optional(),
  failNext: z
    .object({ count: z.number().int().min(0), status: z.number().int().min(400).max(599) })
    .optional(),
  timeoutNext: z
    .object({ count: z.number().int().min(0), hangMs: z.number().int().min(0).optional() })
    .optional(),
  webhooks: z
    .object({
      dropNext: z.number().int().min(0).optional(),
      delayMs: z.number().int().min(0).optional(),
      duplicate: z.boolean().optional(),
      reorderWindowMs: z.number().int().min(1).optional(),
    })
    .optional(),
  failNextRefunds: z.number().int().min(0).optional(),
  slowCardMs: z.number().int().min(0).optional(),
});

declare module 'fastify' {
  interface FastifyRequest {
    account?: Account;
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    throw new SimError(
      400,
      'parameter_invalid',
      result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    );
  }
  return result.data;
}

function hashBody(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(body ?? {}))
    .digest('hex');
}

export function buildApp(
  sim: Simulator,
  options: { logger?: boolean | object } = {},
): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  const store = sim.store;
  const now = () => (sim.options.now ?? Date.now)();

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof SimError) return reply.status(error.status).send(error.toBody());
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    const message = error instanceof Error ? error.message : 'Internal error';
    return reply.status(status).send({
      error: {
        type: 'api_error',
        code: status === 400 ? 'parameter_invalid' : 'internal',
        message,
      },
    });
  });

  /** Bearer API key → account. */
  const authenticate = (request: FastifyRequest): Account => {
    const header = request.headers.authorization ?? '';
    const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const account = key ? store.getAccount(key) : null;
    if (!account)
      throw new SimError(401, 'invalid_api_key', 'Invalid API key', 'authentication_error');
    request.account = account;
    return account;
  };

  /**
   * Wraps a /v1 handler with latency and failure faults and Idempotency-Key replay. The same key
   * with the same body returns the stored response; a different body is a 409.
   */
  const v1 =
    <T>(
      handler: (
        request: FastifyRequest,
        account: Account,
      ) => Promise<{ status: number; body: T }> | { status: number; body: T },
    ) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const account = authenticate(request);
      const faults = account.faults;
      if (faults.latencyMs) await sleep(faults.latencyMs);
      if (faults.failNext && faults.failNext.count > 0) {
        store.setFaults(account.apiKey, {
          ...faults,
          failNext: { ...faults.failNext, count: faults.failNext.count - 1 },
        });
        return reply.status(faults.failNext.status).send({
          error: { type: 'api_error', code: 'injected_failure', message: 'Injected failure' },
        });
      }
      let hangMs = 0;
      if (faults.timeoutNext && faults.timeoutNext.count > 0) {
        hangMs = faults.timeoutNext.hangMs ?? 10_000;
        store.setFaults(account.apiKey, {
          ...faults,
          timeoutNext: { ...faults.timeoutNext, count: faults.timeoutNext.count - 1 },
        });
      }

      const key = request.method === 'POST' ? request.headers['idempotency-key'] : undefined;
      const idempotencyKey = typeof key === 'string' && key.length > 0 ? key : null;
      let result: { status: number; body: unknown };
      if (idempotencyKey) {
        const requestHash = hashBody({ path: request.url, body: request.body });
        const previous = store.getIdempotent(account.apiKey, idempotencyKey);
        if (previous && previous.requestHash !== requestHash) {
          throw new SimError(
            409,
            'idempotency_key_in_use',
            'Idempotency-Key reused with a different request',
            'idempotency_error',
          );
        }
        if (previous) {
          result = { status: previous.statusCode, body: previous.response };
          void reply.header('idempotent-replayed', 'true');
        } else {
          try {
            result = await handler(request, account);
          } catch (error) {
            if (!(error instanceof SimError) || error.status >= 500) throw error;
            result = { status: error.status, body: error.toBody() };
          }
          store.saveIdempotent(
            account.apiKey,
            idempotencyKey,
            requestHash,
            result.status,
            result.body,
          );
        }
      } else {
        result = await handler(request, account);
      }
      if (hangMs) await sleep(hangMs);
      return reply.status(result.status).send(result.body);
    };

  // --- health ---------------------------------------------------------------------------
  app.get('/health', () => ({ status: 'ok', service: 'payment-sim' }));

  // --- provider API ---------------------------------------------------------------------
  app.post(
    '/v1/payment_intents',
    v1((request, account) => {
      const body = parse(CreateIntentBody, request.body);
      const intent = sim.createIntent(account, {
        amount: body.amount,
        currency: body.currency,
        expiresAt: body.expires_at * 1000,
        metadata: body.metadata,
        returnUrl: body.return_url ?? null,
      });
      return { status: 200, body: intentObject(intent, sim.options.publicUrl) };
    }),
  );

  app.get(
    '/v1/payment_intents/:id',
    v1((request, account) => {
      const { id } = request.params as { id: string };
      return {
        status: 200,
        body: intentObject(sim.requireIntent(id, account), sim.options.publicUrl),
      };
    }),
  );

  app.post(
    '/v1/payment_intents/:id/cancel',
    v1((request, account) => {
      const { id } = request.params as { id: string };
      return {
        status: 200,
        body: intentObject(sim.cancelIntent(account, id), sim.options.publicUrl),
      };
    }),
  );

  app.post(
    '/v1/refunds',
    v1((request, account) => {
      const body = parse(CreateRefundBody, request.body);
      const refund = sim.createRefund(account, {
        paymentIntent: body.payment_intent,
        amount: body.amount,
      });
      return { status: 200, body: refundObject(refund) };
    }),
  );

  app.get(
    '/v1/refunds/:id',
    v1((request, account) => {
      const { id } = request.params as { id: string };
      const refund = store.getRefund(id, account.apiKey);
      if (!refund) throw new SimError(404, 'resource_missing', `No such refund: ${id}`);
      return { status: 200, body: refundObject(refund) };
    }),
  );

  // --- hosted checkout ------------------------------------------------------------------
  const wantsJson = (request: FastifyRequest) =>
    (request.headers['content-type'] ?? '').includes('application/json');

  const finish = (request: FastifyRequest, reply: FastifyReply, intentId: string) => {
    const intent = sim.requireIntent(intentId);
    if (wantsJson(request))
      return reply.send({ ...intentObject(intent, sim.options.publicUrl), next: null });
    if (intent.returnUrl) return reply.redirect(returnLink(intent), 303);
    return reply.type('text/html').send(resultPage(intent, now()));
  };

  app.get('/checkout/:id', (request, reply) => {
    const { id } = request.params as { id: string };
    const { card } = request.query as { card?: string };
    const intent = store.getIntent(id);
    if (!intent) return reply.status(404).type('text/html').send('<h1>Checkout not found</h1>');
    const preselect = card && card in TEST_CARDS ? (card as TestCard) : null;
    return reply.type('text/html').send(checkoutPage(intent, preselect, now()));
  });

  app.post('/checkout/:id/pay', (request, reply) => {
    const { id } = request.params as { id: string };
    const { card } = (request.body ?? {}) as { card?: string };
    const testCard = cardByNumber(String(card ?? ''));
    try {
      if (!testCard) throw new SimError(400, 'incorrect_number', 'Unknown test card number.');
      const result = sim.pay(id, testCard);
      if (result.next === 'three_d_secure') {
        if (wantsJson(request))
          return reply.send({
            ...intentObject(result.intent, sim.options.publicUrl),
            next: 'three_d_secure',
          });
        return reply.type('text/html').send(threeDSecurePage(result.intent));
      }
      return finish(request, reply, id);
    } catch (error) {
      if (!(error instanceof SimError) || wantsJson(request)) throw error;
      const intent = store.getIntent(id);
      if (!intent) throw error;
      return reply
        .status(error.status)
        .type('text/html')
        .send(checkoutPage(intent, null, now(), error.message));
    }
  });

  app.post('/checkout/:id/3ds', (request, reply) => {
    const { id } = request.params as { id: string };
    const { result } = (request.body ?? {}) as { result?: string };
    sim.authenticate(id, result === 'pass');
    return finish(request, reply, id);
  });

  // --- admin API (test control) ---------------------------------------------------------
  app.post('/_sim/accounts', (request, reply) => {
    const body = parse(AccountBody, request.body);
    const account = store.upsertAccount({
      apiKey: body.apiKey,
      webhookUrl: body.webhookUrl,
      webhookSecret: body.webhookSecret ?? `whsec_${randomBytes(16).toString('hex')}`,
    });
    return reply.status(201).send(account);
  });

  app.post('/_sim/reset', (request) => {
    const account = authenticate(request);
    store.reset(account.apiKey);
    return { reset: true };
  });

  app.get('/_sim/faults', (request) => authenticate(request).faults);

  app.post('/_sim/faults', (request) => {
    const account = authenticate(request);
    // Zod's optional fields are `T | undefined`; JSON storage drops undefined anyway.
    const faults = parse(FaultsBody, request.body) as Faults;
    store.setFaults(account.apiKey, faults);
    return faults;
  });

  app.get('/_sim/events', (request) => {
    const account = authenticate(request);
    return store.listEvents(account.apiKey).map((event) => ({
      id: event.id,
      type: event.type,
      status: event.status,
      attempts: event.attempts,
      lastError: event.lastError,
      payload: JSON.parse(event.payload) as unknown,
    }));
  });

  app.post('/_sim/events/:id/redeliver', (request) => {
    const account = authenticate(request);
    const { id } = request.params as { id: string };
    const event = sim.redeliver(account, id);
    return { id: event.id, status: event.status };
  });

  /** Runs one scheduler pass now (tests use it to avoid waiting for the interval). */
  app.post('/_sim/tick', async () => {
    await sim.tick();
    return { ok: true };
  });

  return app;
}
