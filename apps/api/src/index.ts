// API entry point: validate config, wire dependencies, listen; on SIGTERM stop accepting
// requests, finish the ones in flight, then close connections.
import { ConfigError, loadConfig } from './config.js';
import { buildApp, createRuntime } from './server.js';

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}

const runtime = createRuntime(config);
await runtime.deps.cache?.ready();
const app = buildApp(runtime.deps, {
  logger: {
    level: config.LOG_LEVEL,
    // No personal data in logs: the customer email travels in a header and the body.
    redact: [
      'req.headers["x-customer-email"]',
      'req.headers.authorization',
      'req.headers["x-internal-token"]',
    ],
  },
});

await app.listen({ port: config.API_PORT, host: config.HOST });

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    void app
      .close()
      .then(() => runtime.close())
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        app.log.error({ err: error }, 'shutdown failed');
        process.exit(1);
      });
  });
}
