# Production readiness

The module is built to run as several stateless API instances and separately scaled workers: no
in-memory state, no in-process timers, idempotent jobs, health and readiness endpoints, graceful
shutdown, configuration validated at start-up. What a real deployment still needs:

## Security and access

- **Authentication** (customer sessions or tokens) and ownership checks on every order endpoint,
  replacing the email header. Authentication for the internal VAT endpoint (service identity,
  not a shared token).
- **Secrets management** (a vault or the cloud provider's secret store) for database
  credentials, provider API keys, webhook secrets and the internal token; rotation of webhook
  signing secrets with a grace period for the old one.
- CORS limited to the real web origin, TLS everywhere, retention rules for personal data in
  orders, notifications and logs.

## Infrastructure

- **Managed Postgres** with backups, point-in-time recovery and a read replica for catalogue
  reads; connection pooling (PgBouncer or the provider's proxy) sized for N API instances.
- **Managed Redis** for the cache, and for the queue either managed Redis with persistence and
  failover or a managed queue (SQS plus EventBridge Scheduler for the delayed expiry), with a
  **dead-letter queue** and alerts on it.
- **Load balancer and CDN.** Static web assets and cacheable catalogue responses
  (`Cache-Control` is already set) from a CDN. Behind the load balancer, enable Fastify's
  **`trustProxy`** and key rate limiting on the forwarded client address; today it uses the
  connecting IP, which would be the load balancer's.
- **Edge rate limiting and bot protection** in front of the API, in addition to the per-IP limit
  in the API.
- Autoscaling: API on request load; workers on queue depth.

## Delivery

- **CD pipeline**: build the images once in CI (the Dockerfiles exist), push to a registry, deploy
  by digest; run migrations as a separate one-shot step before the new version starts (the
  `migrate` entry point already runs under an advisory lock).
- **Enable the end-to-end job in CI**: set the repository variable `RUN_E2E=true`. The job is
  ready (Playwright, full Compose stack, report artifact) but was not run on GitHub Actions
  during the build, and the Compose paths of `pnpm test:integration` and `pnpm test:e2e` were
  verified only in external mode, because the build workspace had no Docker daemon.
- A staging environment with the real providers' test modes; load tests of the catalogue and of
  order creation on a hot product.

## Real providers

- Replace payment-sim and email-sim with real vendors: configure base URLs, keys and webhook
  secrets; register the webhook endpoint; verify the signature format of the real provider in
  the payment adapter.
- Use the provider's reconciliation reports in addition to the reconciler job.
- A real tax service behind `VatRateProvider` if tax rules grow beyond standard rates.

## Operations

- **Monitoring and alerting:** queue depth and job age, dead-letter count, failed notifications,
  refunds stuck in `pending`, expired-order lag (orders past `expires_at` still pending), webhook
  failures and signature rejections, provider error rates, API latency and 5xx rate.
- **Tracing:** the API puts a request id (`X-Request-Id`) in its pino logs and error bodies, but it
  is not yet carried into queued jobs and provider calls (tab 4 planned this); worker logs are
  tied to an order by its id. Pass the request id through job data and provider headers, ship the
  logs to a central store, and add OpenTelemetry traces.
- **Runbooks and tooling** for what is visible but not automated today:
  - a **retry endpoint or admin action for failed notifications** (they stay `failed` with the
    last error; nothing retries them after the last attempt);
  - refunds that failed permanently and automatic refunds of late payments;
  - replaying dead-lettered jobs.
- Customer counters: in production the Customer module should update `completedOrdersCount` and
  `abandonedOrdersCount` by consuming `OrderPaid`, `OrderExpired` and `OrderRefunded` events from
  the outbox, instead of Orders writing them in its own transaction.
