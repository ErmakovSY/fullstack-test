# Decisions, assumptions and limitations

The guiding rule: correctness of the money flow first, then reliability of the background work,
then simplicity. Every choice below was made for one of those three.

## Technical decisions

| Area              | Decision                                                                                                                                                        | Why                                                                                                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Language          | TypeScript everywhere, one pnpm monorepo                                                                                                                        | Required on the backend; one Zod contract (`packages/shared`) is shared by the API, the web app and the mocks, so request and response shapes cannot drift.                          |
| API               | Fastify                                                                                                                                                         | Fast, small, schema validation and good TypeScript support. NestJS would add ceremony this module does not need.                                                                     |
| Business logic    | Pure functions in `packages/domain` (pricing, VAT, coupons, state machine), no I/O                                                                              | Exhaustively unit-tested in milliseconds; the API and worker only orchestrate.                                                                                                       |
| Database          | PostgreSQL with Drizzle and SQL migrations                                                                                                                      | The domain is relational and transactional: row locks, conditional updates, `SKIP LOCKED`, unique constraints for idempotency. Drizzle keeps raw SQL easy where concurrency matters. |
| Money             | Integer minor units, prices and VAT snapshotted on each order line                                                                                              | No float errors; later price or VAT changes never alter an order.                                                                                                                    |
| State changes     | Every status change is one `UPDATE ... WHERE status = expected`                                                                                                 | The database arbitrates races (pay vs expire, double refund): exactly one writer wins.                                                                                               |
| Concurrency       | Stock rows locked in ascending product id, coupon row locked in the order transaction                                                                           | No overselling of the last item or the last coupon use, and no deadlocks between orders with the same products in a different order.                                                 |
| Background work   | BullMQ on a dedicated Redis (`noeviction`, append-only)                                                                                                         | Delayed jobs (expiry), retries with backoff, schedulers; maps to SQS plus EventBridge in production. A sweeper covers lost delayed jobs.                                             |
| Reliable events   | Transactional outbox in Postgres                                                                                                                                | The "order paid" event is written in the payment transaction, so the confirmation email cannot be lost between commit and enqueue.                                                   |
| Idempotency       | `Idempotency-Key` on create, pay and refund; provider keys on intents, refunds and emails; webhook event ids recorded                                           | Double clicks, client retries, provider retries and worker crashes never charge, refund or email twice.                                                                              |
| Webhooks          | Signature checked on the raw body, dedupe and apply in one transaction, 200 only after commit                                                                   | Forged, duplicated, out-of-order and half-processed events are all safe; failures are redelivered by the provider.                                                                   |
| Expiry            | Authoritative in our database (delayed job + sweeper, plus expiry on read); the provider checkout expires at the same time and is cancelled afterwards          | Expiry never depends on the provider or the browser. A payment that still succeeds is refunded automatically.                                                                        |
| Cache             | Separate Redis (`allkeys-lru`, no persistence) for the catalogue and VAT rates; cache-aside with jittered TTL and single-flight refill; `Cache-Control` headers | Absorbs read-heavy peaks. Stock and prices used in orders are never read from the cache. Redis down falls back to Postgres.                                                          |
| Providers         | `PaymentProvider`, `EmailProvider`, `VatRateProvider` adapters, simulators as separate services with their own state                                            | Moving to real vendors changes a base URL and a key, not code. Failures are injected through the simulators, not code stubs.                                                         |
| Frontend          | React, Vite, Tailwind, React Router, TanStack Query, MSW for component tests                                                                                    | TanStack Query handles polling of order status; MSW handlers are built from the shared schemas, so the mocks follow the contract.                                                    |
| Tests             | Vitest, Playwright; real Postgres, Redis and simulators in integration tests                                                                                    | Concurrency, locking and queue behaviour cannot be trusted against mocks.                                                                                                            |
| Local environment | Docker Compose; apps on the host during development                                                                                                             | One command runs everything; bind-mounted source in Docker is slow on Windows.                                                                                                       |

Alternatives considered: `pg-boss` (queue in Postgres) would remove Redis, but BullMQ shows the
production pattern with a separate broker; Mailpit cannot reproduce vendor behaviour such as rate
limits and hard bounces; Prisma would also work, but Drizzle makes raw conditional updates simpler.

## Business rules and product decisions

Decided with the product owner (tab 2 of the planning document).

**Orders**

- The customer is identified by email, matched exactly (letter case included). Orders are listed
  and fetched by that email, sent in a header, never in a URL.
- 1 to 99 units per line; repeated lines for the same product are merged.
- The currency is the customer's; products without a price in it are shown but not purchasable.
- The delivery country (GB or IE) defaults to the profile and can be changed per order; the VAT
  rate follows it. Only the country is captured, no address.
- Stock is reserved on creation, deducted on payment, released on expiry and restocked on refund.
  Backorder products can go below zero.
- An order expires 10 minutes after creation. A total that changed between preview and submit is
  rejected with `PRICE_CHANGED`, so the customer never pays an amount they did not review.

**Pricing, VAT, coupons**

- Line net = unit net × quantity; the coupon discounts eligible lines; VAT per line on the
  discounted net, rounded half-up; totals are sums. The order discount is rounded once and spread
  over eligible lines with largest-remainder rounding, so line discounts add up exactly.
- VAT GB 20%, IE 23%, changeable at runtime without a restart, read through an adapter; tax
  categories with effective dates, so zero-rating a product is a data change.
- One coupon per order, owned by the customer. Optional rules: expired flag, validity window
  (half-open), category, minimum spend, maximum discount; a usage limit that defaults to 1. A
  null-category coupon discounts everything; a coupon that matches no line is rejected with a
  reason. Usage is reserved on creation, redeemed on payment, released on expiry and on refund.
- A 100% coupon gives a zero total: the order is confirmed at once without a checkout.

**Payments, email, refunds**

- The order becomes paid only from a verified webhook, never from the browser redirect.
- A declined payment does not cancel the order; it can be paid again until expiry. One open
  checkout per order: a second Pay click or tab resumes it.
- A payment that succeeds after expiry, or a second payment on a paid order, is refunded
  automatically, with no stock, coupon or counter change.
- The confirmation email is asynchronous, sent once per order, retried on temporary failures,
  never retried on hard bounces, and never changes the order.
- Full refunds only, for paid orders. A completed refund restocks, releases the coupon and
  decrements `completedOrdersCount` (never below 0). A permanent refund failure returns the order
  to paid, and the customer can ask again.
- Counters: `completedOrdersCount` +1 on payment, `abandonedOrdersCount` +1 on expiry.

## Assumptions

- The seller is VAT-registered in both the UK and Ireland, so each order is charged the delivery
  country's rate. Customs duties for UK to Ireland shipments are out of scope.
- Prices are shown net, with a VAT-inclusive estimate for the selected country; the amount
  charged is always the one in the review.
- The provided customer and product data is imported unchanged. No files came with the brief, so
  `infra/seed/data/*.json` are hand-written stand-ins in the same shape; edge-case data lives in a
  separate fixtures file.
- A coupon percentage outside 1–100 in the provided data is treated as invalid and never applied.
- Customers, products and coupons belong to other modules; Orders changes stock and counters only
  through their repositories, inside its own transactions.

## Decisions made during the build

Recorded in [handoff.md](handoff.md) as they were made.

- **Statuses:** the order status is derived from the payment status (`pending → open`,
  `paid → confirmed`, `refund_pending → confirmed`, `refunded → refunded`, `expired → cancelled`).
- **Preview never fails on a coupon:** a rejected coupon comes back with a reason and totals
  without it; creating the order with that coupon is 422 `COUPON_REJECTED`.
- **Idempotency:** the same key with the same body returns the first result; the same key with a
  different body is 409 `IDEMPOTENCY_KEY_REUSED`. The web app sends a new key per Pay click.
- **Payment intent** key is `attempt-<attemptId>` and its `expires_at` is the order's, so retries
  and resumes never create a second intent.
- **Internal VAT endpoint** requires `X-Internal-Token` when `INTERNAL_API_TOKEN` is set.
- **Rate limiting** per client IP in redis-cache over `/api/v1/*`, 100 requests a minute by
  default (room for the web app's polling); not limited when Redis is down.
- **Infrastructure:** two Redis instances with different eviction and persistence; one Postgres
  container with the development, test and template databases; integration tests clone one
  database per Vitest worker from a migrated template; the simulators are shared by development
  and tests, with one account per test worker. The Compose test profile adds its own Postgres on
  tmpfs and Redis pair; `TEST_INFRA=external` runs the same tests against running services.
- **Fixtures** load outside production, and on the Compose stack by default (`SEED_FIXTURES=1`),
  because the end-to-end tests use them.

## Known limitations

- **No authentication.** Identifying the customer by an email header keeps personal data out of
  URLs, but it is not access control: anyone who knows an email can see and act on that
  customer's orders. The internal VAT endpoint is protected only by a shared token.
- **Simulated providers.** Real ones need real webhook secrets, rotation and reconciliation
  reports. email-sim's optional `delivered`/`bounced` webhooks are not built.
- **Failed notifications** stay `failed` in the database with the error; there is no endpoint or
  UI to retry them.
- **Scope:** no partial refunds, currency conversion, shipping costs, order editing or
  customer-initiated cancellation; no delivery address.
- **Stock model:** one pool per product (on hand and reserved), no warehouses.
- **VAT:** only standard rates are seeded, no admin UI for tax categories, no reverse charge, VAT
  numbers or special regions.
- **Late payments** are refunded rather than honoured, so in rare cases a customer is charged and
  then refunded.
- **Rate limiting** keys on the connecting IP; behind a load balancer it needs `trustProxy`
  (see [production readiness](production-readiness.md)).
- **Single instances locally:** one Postgres and two Redis containers, no replication or
  failover; one API and one worker process.
- **Test hooks:** the "webhook processing fails" test injects the failure with a database
  trigger, and the "crash after send" and "relay crash" tests use test-only hooks in the worker.
