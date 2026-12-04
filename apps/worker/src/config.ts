// Worker configuration, validated at start-up (the process refuses to start on invalid config).
import { z } from 'zod';

const int = (fallback: number) => z.coerce.number().int().min(0).default(fallback);

const WorkerConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  HOST: z.string().default('0.0.0.0'),
  WORKER_HEALTH_PORT: int(3001),
  DATABASE_URL: z.url(),
  DATABASE_POOL_MAX: int(10),
  REDIS_QUEUE_URL: z.url(),
  QUEUE_PREFIX: z.string().default('fena'),
  PAYMENT_PROVIDER_URL: z.url(),
  PAYMENT_PROVIDER_API_KEY: z.string().min(1),
  PAYMENT_PROVIDER_TIMEOUT_MS: int(5_000),
  EMAIL_PROVIDER_URL: z.url(),
  EMAIL_PROVIDER_API_KEY: z.string().min(1),
  EMAIL_PROVIDER_TIMEOUT_MS: int(5_000),
  EMAIL_FROM: z.string().min(3).default('orders@fena.local'),
  /** Link in the confirmation email (first entry of WEB_ORIGIN). */
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  /** Sweeper interval (1 minute in production, 1 second in tests). */
  SWEEPER_INTERVAL_MS: int(60_000),
  RECONCILER_INTERVAL_MS: int(60_000),
  /** Attempts open longer than this are checked with the provider by the reconciler. */
  RECONCILER_MIN_AGE_MS: int(30_000),
  OUTBOX_POLL_MS: int(1_000),
  EMAIL_MAX_ATTEMPTS: int(5),
  /** Base of the exponential backoff (doubled per attempt) when no Retry-After is given. */
  RETRY_BASE_MS: int(2_000),
  WORKER_CONCURRENCY: int(5),
});

export type WorkerConfig = z.infer<typeof WorkerConfigSchema>;

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const result = WorkerConfigSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return result.data;
}
