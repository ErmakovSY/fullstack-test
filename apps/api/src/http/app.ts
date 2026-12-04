// The Fastify application: request ids, CORS, error mapping, and every route of the contract.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import {
  CUSTOMER_EMAIL_HEADER,
  ERROR_CODES_WITH_DETAILS,
  IDEMPOTENCY_KEY_HEADER,
  REQUEST_ID_HEADER,
  apiError,
  type ApiError,
  type ErrorCode,
} from '@fena/shared';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { type Config, webOrigins } from '../config.js';
import { type Database } from '../db/client.js';
import { vatRates } from '../db/schema.js';
import { AppError } from '../errors.js';
import { type Cache } from '../infra/cache.js';
import { type JobQueue } from '../infra/queue.js';
import { type PaymentProvider } from '../providers/payment-provider.js';
import { type CatalogService } from '../services/catalog.js';
import { findCustomerByEmail, lookupCustomer } from '../services/customers.js';
import {
  type OrdersDeps,
  createOrder,
  getOrder,
  listOrders,
  previewOrder,
} from '../services/orders.js';
import { type VatRateProvider } from '../services/vat.js';
import { registerPaymentRoutes } from './payment-routes.js';
import { route } from './route.js';

export interface AppDeps {
  config: Config;
  db: Database;
  cache: Cache | null;
  queue: JobQueue;
  vat: VatRateProvider;
  catalog: CatalogService;
  payments: PaymentProvider;
  /** Clock for business rules that use application time (coupon validity, VAT dates). */
  now?: () => Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function errorBody(
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: unknown,
): ApiError {
  const body: Record<string, unknown> = { code, message, requestId };
  if ((ERROR_CODES_WITH_DETAILS as string[]).includes(code) && details !== undefined)
    body.details = details;
  return body as unknown as ApiError;
}

export function buildApp(
  deps: AppDeps,
  options: { logger?: FastifyServerOptions['logger'] } = {},
): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    requestIdHeader: false,
    genReqId: (request) => {
      const incoming = request.headers[REQUEST_ID_HEADER.toLowerCase()];
      return typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
        ? incoming
        : randomUUID();
    },
    bodyLimit: 256 * 1024,
  });
  const now = deps.now ?? (() => new Date());
  const ordersDeps: OrdersDeps = {
    db: deps.db,
    vat: deps.vat,
    queue: deps.queue,
    orderExpiryMs: deps.config.ORDER_EXPIRY_MS,
    log: app.log,
  };

  // JSON bodies are parsed here so the raw text stays available (webhook signatures).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    request.rawBody = text;
    if (text.length === 0) return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(
        new AppError('VALIDATION_ERROR', 'Malformed JSON body', {
          issues: [{ path: ['body'], message: 'Malformed JSON' }],
        }),
        undefined,
      );
    }
  });

  void app.register(cors, {
    origin: webOrigins(deps.config),
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      CUSTOMER_EMAIL_HEADER,
      IDEMPOTENCY_KEY_HEADER,
      REQUEST_ID_HEADER,
    ],
    exposedHeaders: [REQUEST_ID_HEADER, 'Retry-After'],
    maxAge: 600,
  });

  app.addHook('onRequest', (request, reply, done) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
    done();
  });

  // Rate limiting stored in redis-cache, so the limit holds across API instances. A fixed window
  // per client IP over the public API; webhooks and health checks are not limited. If Redis is
  // down the request is let through (the cache is never a single point of failure).
  const windowMs = deps.config.RATE_LIMIT_WINDOW_MS;
  const max = deps.config.RATE_LIMIT_MAX;
  app.addHook('onRequest', async (request, reply) => {
    if (
      !deps.cache ||
      max === 0 ||
      request.method === 'OPTIONS' ||
      !request.url.startsWith('/api/v1/')
    )
      return;
    const window = Math.floor(Date.now() / windowMs);
    const count = await deps.cache.incrementWindow(`ratelimit:${request.ip}:${window}`, windowMs);
    if (count === null || count <= max) return;
    const retryAfterSeconds = Math.max(1, Math.ceil(((window + 1) * windowMs - Date.now()) / 1000));
    return reply
      .status(429)
      .header('retry-after', String(retryAfterSeconds))
      .send(
        errorBody('RATE_LIMITED', 'Too many requests, please slow down', request.id, {
          retryAfterSeconds,
        }),
      );
  });

  app.setNotFoundHandler((request, reply) => {
    void reply
      .status(404)
      .send(apiError('NOT_FOUND', `No route ${request.method} ${request.url}`, request.id));
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.status >= 500) request.log.error({ err: error }, error.message);
      return reply
        .status(error.status)
        .headers(error.headers)
        .send(errorBody(error.code, error.message, request.id, error.details));
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    const message = error instanceof Error ? error.message : 'Unexpected error';
    if (statusCode === 400 || statusCode === 415 || statusCode === 413) {
      return reply.status(400).send(
        errorBody('VALIDATION_ERROR', message, request.id, {
          issues: [{ path: ['body'], message }],
        }),
      );
    }
    // Connection failures of a required dependency are a 503, so clients retry later.
    const code = (error as { code?: string }).code;
    if (
      code === 'ECONNREFUSED' ||
      code === '57P01' ||
      code === '53300' ||
      /timeout exceeded when trying to connect/i.test(message)
    ) {
      request.log.error({ err: error }, 'dependency unavailable');
      return reply
        .status(503)
        .send(errorBody('SERVICE_UNAVAILABLE', 'A required service is unavailable', request.id));
    }
    request.log.error({ err: error }, 'unhandled error');
    return reply.status(500).send(errorBody('INTERNAL_ERROR', 'Unexpected error', request.id));
  });

  // --- operations -------------------------------------------------------------------------
  route(app, 'health', () => ({ status: 200, body: { status: 'ok' as const } }));

  route(app, 'ready', async () => {
    const [database, redisCache, redisQueue] = await Promise.all([
      deps.db.execute(sql`SELECT 1`).then(
        () => 'up' as const,
        () => 'down' as const,
      ),
      deps.cache
        ? deps.cache.ping().then((ok) => (ok ? ('up' as const) : ('down' as const)))
        : ('down' as const),
      deps.queue.ping().then((ok) => (ok ? ('up' as const) : ('down' as const))),
    ]);
    // The cache is optional for serving traffic; the database and the queue are not.
    const ready = database === 'up' && redisQueue === 'up';
    return {
      status: ready ? 200 : 503,
      body: {
        status: ready ? ('ready' as const) : ('not_ready' as const),
        checks: { database, redisCache, redisQueue },
      },
    };
  });

  // --- catalogue --------------------------------------------------------------------------
  const cacheControl = { 'cache-control': 'public, max-age=30, stale-while-revalidate=60' };

  route(app, 'listProducts', async ({ query }) => ({
    status: 200,
    headers: cacheControl,
    body: {
      currency: query.currency,
      deliveryCountry: query.deliveryCountry,
      items: await deps.catalog.list(query.currency, query.deliveryCountry, now()),
    },
  }));

  route(app, 'getProduct', async ({ params, query }) => ({
    status: 200,
    headers: cacheControl,
    body: await deps.catalog.get(params.productId, query.currency, query.deliveryCountry, now()),
  }));

  // --- customers --------------------------------------------------------------------------
  route(app, 'lookupCustomer', async ({ body }) => {
    const customer = await findCustomerByEmail(deps.db, body.email);
    if (!customer) throw new AppError('CUSTOMER_NOT_FOUND', 'No customer with this email');
    return { status: 200, body: await lookupCustomer(deps.db, customer, now()) };
  });

  // --- orders -----------------------------------------------------------------------------
  route(app, 'previewOrder', async ({ body }) => ({
    status: 200,
    body: await previewOrder(ordersDeps, body, now()),
  }));

  route(app, 'createOrder', async ({ headers, body }) => {
    const result = await createOrder(ordersDeps, headers['idempotency-key'], body, now());
    return { status: result.status, body: result.order };
  });

  route(app, 'listOrders', async ({ headers, query }) => ({
    status: 200,
    body: await listOrders(ordersDeps, headers['x-customer-email'], query, now()),
  }));

  route(app, 'getOrder', async ({ headers, params }) => ({
    status: 200,
    body: await getOrder(ordersDeps, headers['x-customer-email'], params.orderId, now()),
  }));

  registerPaymentRoutes(app, deps, ordersDeps);

  // --- internal ---------------------------------------------------------------------------
  route(app, 'updateVatRates', async ({ headers, body }) => {
    const expected = deps.config.INTERNAL_API_TOKEN;
    if (expected) {
      const given = Buffer.from(headers['x-internal-token'] ?? '');
      const wanted = Buffer.from(expected);
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
        throw new AppError('UNAUTHORIZED', 'Missing or wrong X-Internal-Token');
      }
    }
    await deps.db.transaction(async (tx) => {
      for (const rate of body.rates) {
        const values = {
          country: rate.country,
          taxCategory: rate.taxCategory,
          rateBps: rate.rateBps,
          validFrom: new Date(rate.validFrom),
          validTo: rate.validTo ? new Date(rate.validTo) : null,
        };
        await tx
          .insert(vatRates)
          .values(values)
          .onConflictDoUpdate({
            target: [vatRates.country, vatRates.taxCategory, vatRates.validFrom],
            set: { rateBps: values.rateBps, validTo: values.validTo },
          });
      }
    });
    await deps.vat.invalidate();
    const rows = await deps.db
      .select()
      .from(vatRates)
      .orderBy(vatRates.country, vatRates.taxCategory, vatRates.validFrom);
    return {
      status: 200,
      body: {
        upserted: body.rates.length,
        rates: rows.map((r) => ({
          country: r.country as 'GB' | 'IE',
          taxCategory: r.taxCategory as 'standard' | 'reduced' | 'zero',
          rateBps: r.rateBps,
          validFrom: r.validFrom.toISOString(),
          validTo: r.validTo?.toISOString() ?? null,
        })),
      },
    };
  });

  return app;
}
