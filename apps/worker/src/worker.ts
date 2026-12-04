// The worker process (tab 3, section 2): BullMQ workers for the `orders` and `notifications`
// queues, the sweeper and reconciler as job schedulers (one run per interval across instances),
// the outbox relay, and a health endpoint. Everything slow or unreliable runs here, never in
// the API.
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import {
  BullJobQueue,
  type EmailProvider,
  HttpEmailProvider,
  HttpPaymentProvider,
  JOBS,
  NOTIFICATIONS_QUEUE,
  NotificationQueue,
  ORDERS_QUEUE,
  type PaymentProvider,
  RetryableEmailError,
  createDatabase,
  relayOutbox,
  runCancelIntent,
  runExpireOrder,
  runProcessRefund,
  runReconcile,
  sendConfirmationEmail,
  sweepExpiredOrders,
} from '@fena/api/lib';
import { type Job, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { type WorkerConfig } from './config.js';

export const SCHEDULED = { sweep: 'sweep-expired', reconcile: 'reconcile' } as const;

export interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
export function jsonLogger(level: string): Logger {
  const min = level === 'silent' ? Infinity : LEVELS.indexOf(level);
  const write = (lvl: string) => (obj: object, msg: string) => {
    if (LEVELS.indexOf(lvl) < min) return;
    process.stdout.write(
      `${JSON.stringify({ level: lvl, time: new Date().toISOString(), service: 'worker', msg, ...obj })}\n`,
    );
  };
  return { info: write('info'), warn: write('warn'), error: write('error') };
}

export interface WorkerHooks {
  /** Test hooks that simulate a crash at the dangerous moment. */
  crashAfterEmailSend?: () => boolean;
  crashAfterOutboxEnqueue?: () => boolean;
}

export interface RunningWorker {
  port: number;
  /** (Re)creates the sweeper and reconciler schedules. */
  schedule(): Promise<void>;
  close(): Promise<void>;
  relayOnce(): Promise<number>;
}

export async function startWorker(
  config: WorkerConfig,
  options: {
    logger?: Logger;
    payments?: PaymentProvider;
    email?: EmailProvider;
    hooks?: WorkerHooks;
    /** Start the outbox polling loop (tests may drive the relay by hand). */
    relayLoop?: boolean;
  } = {},
): Promise<RunningWorker> {
  const log = options.logger ?? jsonLogger(config.LOG_LEVEL);
  const database = createDatabase(config.DATABASE_URL, { max: config.DATABASE_POOL_MAX });
  const queue = new BullJobQueue(config.REDIS_QUEUE_URL, config.QUEUE_PREFIX);
  const notifications = new NotificationQueue(
    config.REDIS_QUEUE_URL,
    config.QUEUE_PREFIX,
    config.EMAIL_MAX_ATTEMPTS,
  );
  const payments =
    options.payments ??
    new HttpPaymentProvider({
      baseUrl: config.PAYMENT_PROVIDER_URL,
      apiKey: config.PAYMENT_PROVIDER_API_KEY,
      timeoutMs: config.PAYMENT_PROVIDER_TIMEOUT_MS,
    });
  const email =
    options.email ??
    new HttpEmailProvider({
      baseUrl: config.EMAIL_PROVIDER_URL,
      apiKey: config.EMAIL_PROVIDER_API_KEY,
      timeoutMs: config.EMAIL_PROVIDER_TIMEOUT_MS,
    });
  const deps = { db: database.db, queue, payments, log };
  const connection = { url: config.REDIS_QUEUE_URL, maxRetriesPerRequest: null };
  const isFinal = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

  /** Honour Retry-After (429), else exponential backoff from RETRY_BASE_MS. */
  const backoffStrategy = (attemptsMade: number, _type?: string, err?: Error) => {
    if (err instanceof RetryableEmailError && err.retryAfterMs) return err.retryAfterMs;
    return config.RETRY_BASE_MS * 2 ** Math.max(0, attemptsMade - 1);
  };

  const ordersWorker = new Worker(
    ORDERS_QUEUE,
    async (job: Job) => {
      const data = job.data as { orderId?: string; attemptId?: string; refundId?: string };
      switch (job.name) {
        case JOBS.expireOrder:
          return runExpireOrder(deps, data.orderId ?? '');
        case JOBS.cancelIntent:
          return runCancelIntent(deps, data.attemptId ?? '');
        case JOBS.processRefund:
          return runProcessRefund(deps, data.refundId ?? '', { isFinalAttempt: isFinal(job) });
        case SCHEDULED.sweep:
          return sweepExpiredOrders(deps);
        case SCHEDULED.reconcile:
          return runReconcile(deps, { olderThanMs: config.RECONCILER_MIN_AGE_MS });
        default:
          log.warn({ name: job.name }, 'unknown job');
          return null;
      }
    },
    {
      connection,
      prefix: config.QUEUE_PREFIX,
      concurrency: config.WORKER_CONCURRENCY,
      settings: { backoffStrategy },
    },
  );

  const notificationsWorker = new Worker(
    NOTIFICATIONS_QUEUE,
    async (job: Job) => {
      const { orderId } = job.data as { orderId: string };
      return sendConfirmationEmail(
        {
          db: database.db,
          email,
          from: config.EMAIL_FROM,
          webBaseUrl: config.WEB_ORIGIN.split(',')[0] ?? '',
          log,
        },
        orderId,
        {
          isFinalAttempt: isFinal(job),
          crashAfterSend: options.hooks?.crashAfterEmailSend?.() ?? false,
        },
      );
    },
    {
      connection,
      prefix: config.QUEUE_PREFIX,
      concurrency: config.WORKER_CONCURRENCY,
      settings: { backoffStrategy },
    },
  );

  for (const worker of [ordersWorker, notificationsWorker]) {
    worker.on('failed', (job, err) => {
      log.warn(
        {
          queue: worker.name,
          job: job?.name,
          jobId: job?.id,
          attemptsMade: job?.attemptsMade,
          err: err.message,
        },
        'job failed',
      );
    });
    worker.on('error', (err) => log.error({ err: err.message }, 'worker error'));
  }

  // Repeatable jobs through BullMQ job schedulers: one run per interval, whatever the number of
  // worker instances.
  const schedule = async () => {
    await queue.queue.upsertJobScheduler(SCHEDULED.sweep, { every: config.SWEEPER_INTERVAL_MS }, { name: SCHEDULED.sweep });
    await queue.queue.upsertJobScheduler(
      SCHEDULED.reconcile,
      { every: config.RECONCILER_INTERVAL_MS },
      { name: SCHEDULED.reconcile },
    );
  };
  await schedule();

  const relayOnce = (): Promise<number> =>
    relayOutbox(
      { db: database.db, notifications },
      { crashAfterEnqueue: options.hooks?.crashAfterOutboxEnqueue?.() ?? false },
    );
  let relaying = false;
  const relayTimer =
    options.relayLoop === false
      ? null
      : setInterval(() => {
          if (relaying) return;
          relaying = true;
          relayOnce()
            .catch((error: unknown) => log.warn({ err: String(error) }, 'outbox relay pass failed'))
            .finally(() => {
              relaying = false;
            });
        }, config.OUTBOX_POLL_MS);

  const health: Server = createServer((req, res) => {
    if (req.url !== '/health' && req.url !== '/ready') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"code":"NOT_FOUND"}');
      return;
    }
    void (async () => {
      const database_ = await database.db.execute(sql`SELECT 1`).then(
        () => 'up',
        () => 'down',
      );
      const queueUp = (await queue.ping()) ? 'up' : 'down';
      const running = ordersWorker.isRunning() && notificationsWorker.isRunning();
      const ok =
        req.url === '/health' ? running : running && database_ === 'up' && queueUp === 'up';
      res
        .writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({
            status: ok ? 'ok' : 'not_ready',
            checks: { database: database_, redisQueue: queueUp, workers: running ? 'up' : 'down' },
          }),
        );
    })();
  });
  await new Promise<void>((resolve) =>
    health.listen(config.WORKER_HEALTH_PORT, config.HOST, resolve),
  );
  const port = (health.address() as AddressInfo).port;
  log.info({ port }, 'worker started');

  return {
    port,
    schedule,
    relayOnce,
    close: async () => {
      if (relayTimer) clearInterval(relayTimer);
      // Stop taking new jobs and let the running ones finish.
      await Promise.all([ordersWorker.close(), notificationsWorker.close()]);
      await new Promise<void>((resolve) => health.close(() => resolve()));
      await queue.close();
      await notifications.close();
      await database.close();
      log.info({}, 'worker stopped');
    },
  };
}
