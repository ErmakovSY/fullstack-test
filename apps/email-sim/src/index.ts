// email-sim entry point: a transactional email vendor simulator with an inbox UI.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { Store } from './store.js';

const env = process.env;
const port = Number(env.EMAIL_SIM_PORT ?? 4002);
const host = env.HOST ?? '0.0.0.0';

const store = Store.open(env.EMAIL_SIM_DATA_DIR ?? join(tmpdir(), 'fena-email-sim'));
// The development account, created at every start.
const devKey = env.EMAIL_SIM_DEV_API_KEY ?? env.EMAIL_PROVIDER_API_KEY;
if (devKey) store.upsertAccount(devKey);

const app = buildApp(store, {
  logger: { level: env.LOG_LEVEL ?? 'info' },
  defaultInboxAccount: devKey,
});
await app.listen({ port, host });

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void app.close().then(() => {
      store.close();
      process.exit(0);
    });
  });
}
