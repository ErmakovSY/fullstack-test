// Worker entry point: validate config, start the queues and loops; on SIGTERM stop taking new
// jobs, let running ones finish, then exit.
import { loadWorkerConfig } from './config.js';
import { jsonLogger, startWorker } from './worker.js';

let config;
try {
  config = loadWorkerConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const log = jsonLogger(config.LOG_LEVEL);
const worker = await startWorker(config, { logger: log });

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    log.info({ signal }, 'shutting down');
    worker
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        log.error({ err: String(error) }, 'shutdown failed');
        process.exit(1);
      });
  });
}
