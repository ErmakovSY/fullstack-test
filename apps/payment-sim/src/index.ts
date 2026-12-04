// payment-sim entry point: a Stripe-style payment provider simulator (tab 3, section 6).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { Simulator } from './simulator.js';
import { Store } from './store.js';

const env = process.env;
const port = Number(env.PAYMENT_SIM_PORT ?? 4001);
const host = env.HOST ?? '0.0.0.0';
const num = (value: string | undefined, fallback: number) => (value ? Number(value) : fallback);

const store = Store.open(env.PAYMENT_SIM_DATA_DIR ?? join(tmpdir(), 'fena-payment-sim'));
const sim = new Simulator(store, {
  publicUrl: (env.PAYMENT_SIM_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
  webhookRetryBaseMs: num(env.PAYMENT_SIM_WEBHOOK_RETRY_BASE_MS, 1000),
  webhookMaxAttempts: num(env.PAYMENT_SIM_WEBHOOK_MAX_ATTEMPTS, 8),
  webhookTimeoutMs: num(env.PAYMENT_SIM_WEBHOOK_TIMEOUT_MS, 5000),
  refundDelayMs: num(env.PAYMENT_SIM_REFUND_DELAY_MS, 1000),
  slowCardMs: num(env.PAYMENT_SIM_SLOW_CARD_MS, 8000),
});

// The development account, created or updated at every start. In compose the PAYMENT_SIM_DEV_*
// variables are set; on the host (pnpm dev:sims) the app-side names from .env are used, and
// webhooks go to the API on localhost (PAYMENT_WEBHOOK_URL in .env targets Docker).
const devKey = env.PAYMENT_SIM_DEV_API_KEY ?? env.PAYMENT_PROVIDER_API_KEY;
if (devKey) {
  store.upsertAccount({
    apiKey: devKey,
    webhookUrl:
      env.PAYMENT_SIM_DEV_WEBHOOK_URL ??
      `http://localhost:${env.API_PORT ?? '3000'}/webhooks/payments`,
    webhookSecret:
      env.PAYMENT_SIM_DEV_WEBHOOK_SECRET ?? env.PAYMENT_WEBHOOK_SECRET ?? 'whsec_fena_dev',
  });
}

const app = buildApp(sim, { logger: { level: env.LOG_LEVEL ?? 'info' } });
sim.options.log = (msg, extra) => app.log.debug(extra ?? {}, msg);

const timer = setInterval(
  () => {
    sim.tick().catch((error: unknown) => app.log.error({ err: error }, 'scheduler tick failed'));
  },
  num(env.PAYMENT_SIM_TICK_MS, 100),
);

await app.listen({ port, host });

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    void app.close().then(() => {
      store.close();
      process.exit(0);
    });
  });
}
