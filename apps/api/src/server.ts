// Wires the real dependencies from the configuration (used by index.ts and by tests).
import { type Config } from './config.js';
import { type DatabaseHandle, createDatabase } from './db/client.js';
import { type AppDeps, buildApp } from './http/app.js';
import { Cache } from './infra/cache.js';
import { BullJobQueue, type JobQueue } from './infra/queue.js';
import { HttpPaymentProvider, type PaymentProvider } from './providers/payment-provider.js';
import { CatalogService } from './services/catalog.js';
import { DbVatRateProvider } from './services/vat.js';

export interface Runtime {
  deps: AppDeps;
  database: DatabaseHandle;
  close(): Promise<void>;
}

export function createRuntime(
  config: Config,
  overrides: {
    payments?: PaymentProvider;
    queue?: JobQueue;
    cache?: Cache | null;
    now?: () => Date;
  } = {},
): Runtime {
  const database = createDatabase(config.DATABASE_URL, { max: config.DATABASE_POOL_MAX });
  const cache =
    overrides.cache !== undefined
      ? overrides.cache
      : new Cache(config.REDIS_CACHE_URL, config.CACHE_KEY_PREFIX);
  const queue = overrides.queue ?? new BullJobQueue(config.REDIS_QUEUE_URL, config.QUEUE_PREFIX);
  const vat = new DbVatRateProvider(database.db, cache, config.VAT_CACHE_TTL_SECONDS);
  const deps: AppDeps = {
    config,
    db: database.db,
    cache,
    queue,
    vat,
    catalog: new CatalogService(database.db, cache, vat, config.CATALOGUE_CACHE_TTL_SECONDS),
    payments:
      overrides.payments ??
      new HttpPaymentProvider({
        baseUrl: config.PAYMENT_PROVIDER_URL,
        apiKey: config.PAYMENT_PROVIDER_API_KEY,
        timeoutMs: config.PAYMENT_PROVIDER_TIMEOUT_MS,
      }),
    ...(overrides.now ? { now: overrides.now } : {}),
  };
  return {
    deps,
    database,
    close: async () => {
      await queue.close().catch(() => undefined);
      await cache?.close();
      await database.close();
    },
  };
}

export { buildApp };
