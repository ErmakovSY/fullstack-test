// Every setting comes from the environment, validated at startup: the process refuses to start
// with missing or invalid config instead of failing later (tab 4, section 13).
import { z } from 'zod';

const url = z.url();
const int = (fallback: number) => z.coerce.number().int().min(0).default(fallback);

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  HOST: z.string().default('0.0.0.0'),
  API_PORT: int(3000),
  DATABASE_URL: url,
  DATABASE_POOL_MAX: int(10),
  REDIS_CACHE_URL: url,
  REDIS_QUEUE_URL: url,
  /** Prefix of every cache key (tests use one per worker). */
  CACHE_KEY_PREFIX: z.string().default('fena:'),
  /** BullMQ key prefix (tests use one per worker). */
  QUEUE_PREFIX: z.string().default('fena'),
  /** Browser origins allowed by CORS, comma-separated. */
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  INTERNAL_API_TOKEN: z.string().optional(),
  ORDER_EXPIRY_MS: int(600_000),
  CATALOGUE_CACHE_TTL_SECONDS: int(45),
  VAT_CACHE_TTL_SECONDS: int(60),
  PAYMENT_PROVIDER_URL: url,
  PAYMENT_PROVIDER_API_KEY: z.string().min(1),
  PAYMENT_PROVIDER_TIMEOUT_MS: int(5_000),
  PAYMENT_WEBHOOK_SECRET: z.string().min(8),
  /**
   * Where the hosted checkout sends the browser back. `{orderId}` is replaced; without it the
   * order id is appended as a path segment (".../orders" → ".../orders/<id>").
   */
  PAYMENT_RETURN_URL: z.string().default('http://localhost:5173/orders/{orderId}'),
  RATE_LIMIT_MAX: int(100),
  RATE_LIMIT_WINDOW_MS: int(60_000),
});

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new ConfigError(`Invalid configuration:\n${issues}`);
  }
  return result.data;
}

export function returnUrlFor(config: Pick<Config, 'PAYMENT_RETURN_URL'>, orderId: string): string {
  const template = config.PAYMENT_RETURN_URL;
  return template.includes('{orderId}')
    ? template.replaceAll('{orderId}', encodeURIComponent(orderId))
    : `${template.replace(/\/$/, '')}/${encodeURIComponent(orderId)}`;
}

export function webOrigins(config: Pick<Config, 'WEB_ORIGIN'>): string[] {
  return config.WEB_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}
