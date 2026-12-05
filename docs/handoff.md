# Hand-over notes

Gate hand-overs, contract changes and requests between agents (DevOps, Backend, Frontend).
Newest entries first. A change in another agent's area is requested here; the owner makes it.

---

## D6 — clean-clone check, README and docs (DevOps, 2026-12-05)

**Clean-clone check** (fresh clone of `dev` at `2a4a710`, README only, no-Docker mode on native
Postgres/Redis, fresh database): install, migrate, seed (11 customers, 21 coupons, 21 products,
4 VAT rates), simulators, api, worker and web all healthy; `pnpm test` (274 tests),
`TEST_INFRA=external pnpm test:integration` (63 api + 26 worker) and `TEST_INFRA=external pnpm
test:e2e` (4 Playwright tests) pass. Gaps found and fixed in the README: the no-Docker path did
not mention `pnpm dev:sims` or the one-time Playwright browser install. Environment note: this
workspace cannot download Playwright's Chromium, so e2e ran with `E2E_BROWSER_CHANNEL=chrome`.

**Not verified here (no Docker daemon):** `pnpm stack:up`, `pnpm infra:up`, the Compose modes of
`pnpm test:integration` / `pnpm test:e2e`, the image builds, and the CI jobs on GitHub. They need a
run on Windows with Docker Desktop (and `RUN_E2E=true` for the CI e2e job).

**Docs:** README rewritten (setup with Docker, development mode, no-Docker mode, demo walkthrough,
tests on Windows, seed data); new `docs/architecture.md` (Mermaid version of tab 3's diagram),
`docs/decisions.md` (decisions, assumptions, limitations) and `docs/production-readiness.md`; a
summary at the top of `docs/ai-usage.md`.

**Config tidy:** `.env.example` lists the optional API and worker settings as commented defaults;
`PAYMENT_PROVIDER_PUBLIC_URL` is only read by Compose (payment-sim's public URL), so it was
removed from the api/worker container environment. (The Gate A table below still lists it for
api and worker; this entry supersedes that row.)

**Gaps for other areas (not fixed):** the request id is not carried into queued jobs and provider
calls (backend; listed in production readiness); `pnpm db:migrate` prints "database is up to date"
also after applying migrations to an empty database (backend, cosmetic).

## F5 — refunds, end-to-end tests, responsive check (Frontend, 2026-12-04)

- **Refund (web):** confirm step → `POST /orders/:id/refund` with one `Idempotency-Key` per
  action (reset after the 202, so asking again after a permanent failure is a new request);
  `refund_pending` is polled every 3 s; `refunded` and failed states use
  `REFUND_FAILURE_REASONS` wording, and a failed refund offers "Request the refund again". The
  mocks follow the API (refund success, or a permanent failure back to `paid` via
  `mockDb.failNextRefunds`).
- **End-to-end (`e2e/`, `@fena/e2e`, Playwright 1.65):** `order-lifecycle.spec.ts` is tab 5's
  scenario (coupon + delivery to IE for a GB customer → declined → paid on the hosted checkout →
  email in the inbox → refund → refunded) and `responsive.spec.ts` checks five screens at 375 /
  768 / 1280 px. Run with `pnpm test:e2e` (see `e2e/README.md`, including Windows with Docker
  Desktop). Verified green here twice with `TEST_INFRA=external` on native Postgres/Redis, the
  simulators, api, worker and web (4 tests, about 17 s).
- **Responsive:** no sideways scrolling and the right navigation at each width; one fix (an
  unavailable product showed "No price in GBP" and "Not sold in GBP"; now only the reason).

**For DevOps:** CI already installs Chromium with `playwright install --with-deps chromium` for
`e2e/` and uploads `e2e/playwright-report`; the e2e job can be switched on (`RUN_E2E=true`). I
could not run the Compose mode here (no Docker); it was verified in external mode only.

## F4 — web app on the real API (Frontend, 2026-12-04)

The web app talks to the API by default; the MSW mocks stay for component tests and for
`VITE_API_MOCKS=true` (now shaped like the API: zero-total orders have no actions, the mock
checkout returns with `?payment_intent=…&redirect_status=…`).

- **Pay:** a new `Idempotency-Key` per click; only an automatic retry of the same click (network
  error or timeout, once) reuses it. Create order and refund keep one key per action and body.
- **Checkout:** redirect to `checkoutUrl` (the success/declined shortcuts send `testCard`, which
  payment-sim preselects); on the return to `/orders/:orderId?…&redirect_status=…` the page shows
  "Confirming your payment" while the order is still pending and polls every second for about
  30 s (then every 3 s) until the webhook result is in. A second click resumes the open checkout.
- **Wording:** decline and refund reasons use `PAYMENT_FAILURE_REASONS` and
  `REFUND_FAILURE_REASONS` (typed maps, with a fallback for unknown strings).
- **Refund:** unchanged wiring to `POST /orders/:id/refund` (live at gate D).

Verified on this workspace (native Postgres/Redis, migrate + seed into `fena_dev`, simulators,
API and web on the host, default `.env` with the cross-origin `VITE_API_URL`): lookup →
products → cart with ELEC20 → place order → declined card on payment-sim → back, decline shown →
success card → back, order Confirmed/Paid within a second; list shows it. Also checked via the
API that a second Pay with a new key returns `200 resumed: true` with the same checkout URL.

- **Build fix:** with a root `.env` (copied from `.env.example`, which sets
  `NODE_ENV=development`), `vite build` applied that value and bundled React's development builds
  (742 kB instead of 507 kB). `@fena/web`'s `build` script is now `node scripts/build.mjs`, which
  sets `NODE_ENV=production` before calling Vite's `build()`. The Docker image was not affected
  (`.env` is in `.dockerignore`), and the Dockerfile command is unchanged.

No new contract requests. (`VITE_API_MOCKS=false` is now in `.env.example`, D5a.)

## D5a — fixes requested by Backend and Frontend (DevOps, 2026-12-04)

1. **`vitest.shared.ts` resolve conditions** (B2 request 1): now Vite's defaults plus
   `@fena/source`, without `import`/`default`. It exports `nodeConditions`
   (`@fena/source, module, node, development|production`) used by `unitConfig` and
   `integrationConfig`, and `browserConditions` (`… browser …`) matching `apps/web/vite.config.ts`.
   Verified: the 62 api integration tests (`pg`) pass with the shared config.
   **Backend:** `apps/*/vitest.node.ts` can go. For a global setup use
   `mergeConfig(integrationConfig, { test: { globalSetup: ['./test/support/global-setup.ts'] } })`.
   Your files, so DevOps did not change them.
2. **`SEED_FIXTURES`** (B2 request 2): the compose `migrate` service sets
   `SEED_FIXTURES=${SEED_FIXTURES:-1}`. The Compose stack is only used locally, for the final check
   and end-to-end tests, so fixtures load by default; `SEED_FIXTURES=0` in `.env` seeds only the
   provided data. `pnpm test:e2e` always forces `1`. On the host, `pnpm db:seed` keeps the
   backend's rule (fixtures unless `NODE_ENV=production`). Documented in `.env.example` as a
   commented line.
3. **`VITE_API_MOCKS=false`** added to `.env.example` with a comment (F2/F3 request).
4. **ESLint React block** (F1 note): kept in the root config, with both plugins kept as root
   devDependencies (the root config must resolve them). Tidied: presets are spread before
   `files`/`ignores`, so the `apps/web` scoping always wins.

## Gate D — backend complete (Backend, 2026-12-04)

Workers, expiry (delayed job + sweeper), confirmation email, refunds and reconciliation work;
the integration, provider and worker tests of tab 5 pass (`TEST_INFRA=external pnpm
test:integration`: 63 api + 26 worker tests, plus the simulators' and adapters' tests).

### Run everything on the host (native services, no Docker)

```bash
pnpm install && cp .env.example .env     # once
pnpm infra:native up                     # Postgres + both Redis (or: pnpm infra:up with Docker)
pnpm db:migrate && pnpm db:seed
pnpm dev:sims                            # payment-sim :4001, email-sim :4002 (inbox: http://localhost:4002/inbox)
pnpm dev                                 # api :3000, worker :3001 (/health, /ready), web :5173
# or one at a time: pnpm --filter @fena/api dev / pnpm --filter @fena/worker dev
```

Verified on the host: create → pay on the hosted checkout → webhook → `confirmed/paid` →
confirmation email in the inbox → `POST /refund` → `refund_pending` → provider refund →
`refunded`, stock restocked and the coupon released.

### Worker (`apps/worker`, same codebase as the API through `@fena/api/lib`)

| Piece            | How                                                                                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expire-order`   | delayed job per order (jobId = order id), queued by the API after commit                                                                                                                                                                                                                                                  |
| Sweeper          | BullMQ job scheduler every `SWEEPER_INTERVAL_MS`; `FOR UPDATE SKIP LOCKED` batches of 100                                                                                                                                                                                                                                 |
| `cancel-intent`  | cancels the open checkout after expiry; retried while the provider is down; a success that raced it becomes a late payment (automatic refund)                                                                                                                                                                             |
| Outbox relay     | polls every `OUTBOX_POLL_MS` with `SKIP LOCKED`; adds `send-confirmation-email` (jobId `order-confirmation-<orderId>`) and marks the events published in one transaction                                                                                                                                                  |
| Email            | notification row per order; provider `Idempotency-Key` = notification id; up to `EMAIL_MAX_ATTEMPTS` (5) with backoff from `RETRY_BASE_MS`, honouring `Retry-After`; hard bounces and other 4xx are not retried; the last failure leaves `notifications.status = 'failed'` with `last_error`. The order is never touched. |
| `process-refund` | provider refund with key `refund-<refundId>`; transient errors retry, a permanent failure (or the last attempt) marks the refund failed                                                                                                                                                                                   |
| Reconciler       | job scheduler every `RECONCILER_INTERVAL_MS` (60 s): attempts open/processing for longer than `RECONCILER_MIN_AGE_MS` (30 s) and refunds still pending                                                                                                                                                                    |

Optional worker settings (defaults in brackets): `RECONCILER_INTERVAL_MS` (60000),
`RECONCILER_MIN_AGE_MS` (30000), `OUTBOX_POLL_MS` (1000), `EMAIL_MAX_ATTEMPTS` (5),
`RETRY_BASE_MS` (2000), `WORKER_CONCURRENCY` (5), `EMAIL_PROVIDER_TIMEOUT_MS` (5000). The
compose `worker` service needs no change. SIGTERM: stop taking jobs, finish running ones, close.

### Refunds (for F5)

- `POST /api/v1/orders/:id/refund` with `X-Customer-Email` and `Idempotency-Key`, empty body →
  202 `{ refund, order }`: refund `pending`, order `confirmed` / `refund_pending`,
  `availableActions: []`. Poll the order while `refund_pending`.
- Success: order `refunded` / `refunded`, `refund.status = 'succeeded'`, stock restocked, coupon
  released, `completedOrdersCount` −1 (never below 0).
- Permanent failure: order back to `confirmed` / `paid` with `availableActions: ['refund']` and
  `refund: { status: 'failed', failureReason }` (`REFUND_FAILURE_REASONS`, e.g.
  `refund_declined_by_bank`); asking again creates a new refund (use a new key).
- A repeated request (same or another key) while one is active returns the same refund. 409
  `REFUND_NOT_ALLOWED` for orders that are not paid (pending, expired, zero-total).
- payment-sim: `POST /_sim/faults {"failNextRefunds": 1}` with the dev key makes the next refund
  fail permanently, for the UI's failure state.

### Other B6/B7 changes

- **Rate limiting** in redis-cache: `RATE_LIMIT_MAX` requests per `RATE_LIMIT_WINDOW_MS` per
  client IP over `/api/v1/*` (webhooks and health checks excluded) → 429 `RATE_LIMITED` with
  `Retry-After` and `details.retryAfterSeconds`; `0` disables it; Redis down = not limited. The
  default (100/min) leaves room for the web app's 3 s polling.
- **Graceful shutdown**: the api closes the server (in-flight requests finish), then the queue,
  cache and pool; the worker as above.
- **Health**: api `GET /health` (liveness), `GET /ready` (database + queue Redis; cache reported);
  worker `GET /health` (workers running), `GET /ready` (+ database + queue Redis).
- The confirmation email contains the order number, every line (quantity, unit net price,
  discount, VAT rate, line total), subtotal, discount with the coupon code, VAT, total paid,
  currency, delivery country and a link to `/orders/:id`.

### Tab 5 coverage

- Integration (`apps/api/test/orders.int.test.ts`, `apps/worker/test/refunds.int.test.ts`): unknown
  email incl. letter case, single-use coupon reuse and release after expiry and after refund, **last
  item**, **last coupon use**, backorder, pay twice, stock lifecycle, counters incl. never below 0,
  refund only when paid, refund twice, permanent refund failure then success, double submit,
  PRICE_CHANGED, no deadlock with opposite product order, foreign email, expiry on read, runtime
  VAT change, cache hit and Redis-down fallback, rate limiting.
- Provider and webhook (`payments.int.test.ts`, `refunds.int.test.ts`, `expiry.int.test.ts`):
  duplicate, out of order, invalid signature, lost webhook reconciled, **late payment
  auto-refunded with no restock or counter change**, **pay vs expire race**, expiry on time while
  the provider is down, resumed checkout, second payment refunded, unacknowledged webhook applied
  on redelivery, intent creation timeout, refund fails then retried.
- Worker (`expiry`, `email`, `outbox` tests): expiry with the 2 s timeout, **sweeper recovers a
  lost delayed job**, **503 twice then sent**, 429 with Retry-After, **hard bounce not retried,
  order stays paid**, **crash after send sends one email**, duplicate job sends once, **outbox
  published after a relay crash and restart, exactly one email**.

### Not done / known gaps

- End-to-end Playwright test: frontend (F5).
- No endpoint to retry a `failed` notification (it stays visible in the database for manual
  follow-up, as specified); email-sim's optional `delivered`/`bounced` webhooks are not built.
- The "webhook processing fails" test injects the failure with a database trigger; the "crash
  after send" and "relay crash" tests use test-only hooks in the worker.
- Rate limiting is per client IP behind no proxy (`trustProxy` is off); behind a load balancer it
  should be enabled and keyed on the forwarded address.

## Gate C — order and payment flow live (Backend, 2026-12-04)

Customer lookup, catalogue, preview, order creation, list, detail and payment start run against
the real database; payment-sim serves the hosted checkout and sends signed webhooks that the API
applies. Frontend: switch F4 from the mocks to the API.

### Run it on the host (native services, no Docker)

```bash
pnpm install
cp .env.example .env              # once; the defaults work on the host
pnpm infra:native up              # Postgres 5432, redis-cache 6379, redis-queue 6380 (Linux, no Docker)
                                  # with Docker instead: pnpm infra:up (also starts the simulators)
pnpm db:migrate && pnpm db:seed   # schema, provided data (stand-ins), VAT rates, fixtures
pnpm dev:sims                     # payment-sim :4001, email-sim :4002 (skip if they run in Docker)
pnpm --filter @fena/api dev       # API :3000  (pnpm dev starts api, worker and web together)
```

- Simulators on the host send webhooks to `http://localhost:${API_PORT}/webhooks/payments`
  with `PAYMENT_WEBHOOK_SECRET`; in Docker they use `PAYMENT_WEBHOOK_URL`
  (`host.docker.internal:3000`). Both reach an API running on the host.
- `pnpm dev:sims` must run from a checkout of `dev` that includes B3: older placeholder simulator
  processes answer `/health` with `"placeholder": true` and must be stopped first.
- Integration tests without Docker: `TEST_INFRA=external pnpm test:integration` with the
  simulators running (62 api tests, 6 worker contract tests).

### Sample calls

```bash
A=http://localhost:3000/api/v1
E=olivia.bennett@example.co.uk     # stand-in customer (GB, GBP); fixtures: gb.basic@fixtures.test, coupons@fixtures.test, ...

curl -s "$A/products?currency=GBP&deliveryCountry=GB"
curl -s -X POST $A/customers/lookup -H 'content-type: application/json' -d "{\"email\":\"$E\"}"
curl -s -X POST $A/orders/preview -H 'content-type: application/json' \
  -d "{\"email\":\"$E\",\"lines\":[{\"productId\":\"prd_001\",\"quantity\":1}],\"couponCode\":\"SOFA15\"}"
# → expectedTotal: 55 998 for this basket (54 900 − 15% = 46 665 net + 9 333 VAT); send it back:
curl -s -X POST $A/orders -H 'content-type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"email\":\"$E\",\"lines\":[{\"productId\":\"prd_001\",\"quantity\":1}],\"couponCode\":\"SOFA15\",\"expectedTotal\":55998}"
curl -s $A/orders -H "X-Customer-Email: $E"
curl -s $A/orders/<orderId> -H "X-Customer-Email: $E"
curl -s -X POST $A/orders/<orderId>/payments -H 'content-type: application/json' \
  -H "X-Customer-Email: $E" -H "Idempotency-Key: $(uuidgen)" -d '{"testCard":"success"}'
```

### Checkout flow (F4)

1. `POST /orders/:id/payments` with a new `Idempotency-Key` per Pay click (a network retry of the
   same click reuses it). 201 = new checkout, 200 = `resumed: true` (an open checkout already
   exists; same URL, never a second charge). `testCard: 'success' | 'declined'` preselects the card.
2. Redirect the browser to `checkoutUrl` (payment-sim's hosted page; test cards are listed there,
   including 3-D Secure and a slow card).
3. payment-sim redirects back to `PAYMENT_RETURN_URL` = `http://localhost:5173/orders/<orderId>
?payment_intent=…&redirect_status=…`. The redirect is informational only; the order becomes
   paid when the signed webhook is applied, so the page polls `GET /orders/:id` while `pending`.
4. Declined: `lastPaymentAttempt.status = 'failed'`, `failureReason` from
   `PAYMENT_FAILURE_REASONS`, `availableActions: ['pay']`; Pay again with a **new** key (reusing the
   key of the declined attempt returns that failed attempt).
5. Errors: `ORDER_EXPIRED` (409) after expiry, `ORDER_NOT_PAYABLE` (409) for paid, refunding or
   zero-total orders, `PAYMENT_PROVIDER_ERROR` (502) when the provider is down (retry later; the
   open attempt is resumed).

### Behaviour decided in B5

- The provider intent is created with key `attempt-<attemptId>`, so a timeout retry or a resume
  from another tab never creates a second intent. Its `expires_at` is the order's.
- Webhook: signature (300 s tolerance) checked on the raw body before parsing (401
  `INVALID_SIGNATURE`); event id recorded and the event applied in one transaction; duplicates
  answer 200 without effect; errors answer 500 so the provider retries.
- A success on an expired order (late payment) or on a paid/refunding/refunded order (second
  payment) keeps the order as it is, flags the attempt `needs_refund` and inserts an `automatic`
  refund (`pending`) + a `process-refund` job. Pay vs expire is arbitrated by the conditional
  update on `pending`; a test races them six times and checks stock and counters each time.
- `reconcilePaymentAttempts()` (`apps/api/src/services/reconciler.ts`) recovers lost webhooks; the
  worker will run it every minute in B6.

### Not done yet (B6/B7)

- Worker: consumers for `expire-order`, `cancel-intent`, `process-refund`, the sweeper, the outbox
  relay and the confirmation email, and scheduling the reconciler. Until then, expiry happens on
  read (detail, list, payment start) and late-payment refunds stay `pending`.
- `POST /orders/:id/refund` (customer refunds) and the refund webhooks end to end (the handler
  for `refund.succeeded`/`refund.failed` is in place).
- Rate limiting; the "webhook failure" test injects the failure with a database trigger.

## B4 — Orders API (Backend, 2026-12-04)

`apps/api` is the real Fastify API now (`pnpm --filter @fena/api dev`, port `API_PORT`). Every
route is registered from the `@fena/shared` endpoint registry and validated with its schemas.

- **Contract changes (announced here and in the commit):**
  1. The OpenAPI generator moved to a subpath: `import { buildOpenApiDocument } from
'@fena/shared/openapi'`; the root entry no longer exports it (F2/F3 request 3).
  2. New exports `PAYMENT_FAILURE_REASONS` (`card_declined`, `insufficient_funds`,
     `authentication_failed`, `expired`, `provider_error`) and `REFUND_FAILURE_REASONS`
     (`refund_declined_by_bank`, `provider_error`); `failureReason` stays a string, so keep a
     fallback message (F2/F3 request 4).
- **Zero-total orders** are confirmed on creation (see the Gate B decisions list): 201 with
  `confirmed`/`paid`, `paidAt` set and `availableActions: []` (F2/F3 request 1).
- **Return URL** (B5 uses it): `PAYMENT_RETURN_URL`, default
  `http://localhost:5173/orders/{orderId}`; `{orderId}` is replaced, and a value without it
  (like `.env.example`'s `http://localhost:5173/orders`) gets `/<orderId>` appended, so the
  current `.env.example` already returns to the SPA route (F2/F3 request 2).
- **HTTP:** `X-Request-Id` echoed when valid (`[A-Za-z0-9._:-]{1,128}`) or generated, on every
  response and in every error body; CORS for `WEB_ORIGIN` (comma-separated) allows
  `Content-Type`, `X-Customer-Email`, `Idempotency-Key`, `X-Request-Id` and exposes
  `X-Request-Id`, `Retry-After`. Catalogue responses carry
  `Cache-Control: public, max-age=30, stale-while-revalidate=60`.
- **Orders list cursor** is opaque (an order id); `limit` 1–50, default 20.
- **Expiry on read:** detail and list expire an overdue `pending` order before answering.
- **Config** (validated at start-up, the process exits on invalid values): the `.env.example`
  names, plus optional `CACHE_KEY_PREFIX` (default `fena:`), `QUEUE_PREFIX` (`fena`),
  `VAT_CACHE_TTL_SECONDS` (60), `PAYMENT_PROVIDER_TIMEOUT_MS` (5000), `DATABASE_POOL_MAX` (10).
  `INTERNAL_API_TOKEN`, when set, is required as `X-Internal-Token` on `PUT
/api/v1/internal/vat-rates`.
- **Queue:** BullMQ queue `orders` (prefix `QUEUE_PREFIX`) with jobs `expire-order` (jobId =
  order id, delayed by the time left), `cancel-intent` (jobId `cancel-intent-<attemptId>`) and
  `process-refund` (jobId `refund-<refundId>`); the worker consumes them in B6.

## B3 — simulators and provider adapters (Backend, 2026-12-04)

**payment-sim** (`apps/payment-sim`, port 4001; state in SQLite under `PAYMENT_SIM_DATA_DIR`):

- Provider API (Bearer API key; POSTs honour `Idempotency-Key`, same key + different body = 409):
  `POST /v1/payment_intents` (`amount` ≥ 1, `currency`, `expires_at` unix seconds, `metadata`,
  `return_url`) → intent with `checkout_url`; `GET /v1/payment_intents/:id`;
  `POST /v1/payment_intents/:id/cancel` (409 when succeeded or processing); `POST /v1/refunds`
  (`pending`, result by webhook; 400 unpaid, 409 already refunded); `GET /v1/refunds/:id`.
- Hosted checkout `GET /checkout/:id?card=success|declined` (preselects the card), test cards
  4242 4242 4242 4242 success, 4000 0000 0000 0002 declined, 4000 0000 0000 9995 insufficient
  funds, 4000 0000 0000 3220 3-D Secure step, 4000 0000 0000 0077 slow (processing, then succeeds
  after `PAYMENT_SIM_SLOW_CARD_MS`, default 8 s). Refuses payment after `expires_at`. Redirects to
  `return_url?payment_intent=…&redirect_status=…`. A JSON POST to `/checkout/:id/pay` with
  `{ "card": "<number>" }` does the same without a browser (tests).
- Webhooks to the account's URL with `Fena-Signature: t=…,v1=<HMAC-SHA256 of "t.body">`, retried
  with exponential backoff (`PAYMENT_SIM_WEBHOOK_RETRY_BASE_MS`, 8 attempts).
- Admin (test control, scoped to the Bearer key): `POST /_sim/accounts` `{ apiKey, webhookUrl,
webhookSecret? }`, `POST /_sim/reset`, `GET|POST /_sim/faults` (`latencyMs`,
  `failNext {count,status}`, `timeoutNext {count,hangMs}`, `webhooks {dropNext, delayMs, duplicate,
reorderWindowMs}`, `failNextRefunds`, `slowCardMs`), `GET /_sim/events`,
  `POST /_sim/events/:id/redeliver`, `POST /_sim/tick`.
- Dev account at start-up from `PAYMENT_SIM_DEV_*` (compose) or, on the host, from
  `PAYMENT_PROVIDER_API_KEY` / `PAYMENT_WEBHOOK_SECRET` with webhooks to
  `http://localhost:${API_PORT}/webhooks/payments`.

**email-sim** (`apps/email-sim`, port 4002): `POST /v1/messages` (Bearer, `Idempotency-Key`
returns the first message) → 202 `{ id, status: 'accepted' }`; faults `failNext {count, status
429|5xx, retryAfterSeconds}`, `timeoutNext`, `bounce [addresses]` (and any `@bounce.test`
address) → 422 `hard_bounce`; `GET /_sim/messages[?to=]`, `POST /_sim/reset`, `GET|POST
/_sim/faults`, `POST /_sim/accounts`. Inbox UI at `http://localhost:4002/inbox`.

**Adapters:** `apps/api/src/providers/payment-provider.ts` (5 s timeout, retries only
idempotent calls with the same key, errors classified transient/permanent),
`apps/api/src/providers/webhook-signature.ts` (constant-time, 300 s tolerance),
`apps/worker/src/providers/email-provider.ts` (classifies 429/5xx/timeouts as transient, other
4xx as permanent; the job retries). Contract tests: `apps/api/test/payment-provider.int.test.ts`,
`apps/worker/test/email-provider.int.test.ts`. No compose or env changes needed.

## F2 and F3 — screens on mocks (Frontend, 2026-12-04)

`apps/web` now uses `@fena/shared` for every request, response, enum, header name and error
code; the provisional F1 types and codes are gone (`INVALID_ORDER_STATE` included).

- **Typed calls** (`apps/web/src/api/ordersApi.ts`): paths come from `endpoints` (via
  `buildPath`), bodies are `CreateOrderRequest` etc., and every success body is parsed with the
  endpoint's response schema (a drift shows as `INVALID_RESPONSE`). Errors keep the flat body;
  `error.detailsFor('PRICE_CHANGED')` gives typed details. Every `ErrorCode` has a message
  (`Record<ErrorCode, string>`), so a new code fails the web typecheck until it gets one.
- **Screens:** start (lookup, exact-case email), products (net + VAT-inclusive estimate, stock
  levels, not-purchasable reasons, 0–99 steppers, delivery country), cart and review (live
  preview debounced 250 ms, coupon selector from `couponOptions` with reasons, blocked submit on a
  rejected coupon or `insufficientStock`, `PRICE_CHANGED` shows `details.preview` and the old and
  new totals), orders list (cursor "Load more", both status badges), order detail (both
  statuses, lines with discount and VAT, last attempt with decline reason, refund state, cosmetic
  countdown that refetches at zero, actions from `availableActions`, polling every 3 s while
  `pending` or `refund_pending`). A zero-total order is shown as paid by coupon, with no Pay.
- **Idempotency:** one key per action and request body (`useIdempotencyKey().keyFor(body)`), so
  retries reuse it and a changed body (new `expectedTotal`) gets a new one; reset after success.
- **Mocks** (`apps/web/src/mocks`): MSW handlers generated from `endpoints` validate headers,
  params, query and body with the contract schemas (400 `VALIDATION_ERROR`) and parse every
  response with the response schema. Behind them a small in-memory backend prices baskets with
  `@fena/domain` (dev dependency of the web app only), and simulates idempotency, PRICE_CHANGED,
  stock reservation, expiry on read, one open checkout, test-card outcomes and refunds.
  Development on mocks: `VITE_API_MOCKS=true pnpm --filter @fena/web dev` (MSW 3 `msw/vite`
  plugin serves the worker; the mocks are removed from production builds).

**Requests to the backend:**

1. **Zero-total orders:** the coordinator says they are confirmed at once without a checkout,
   while the B1 notes list it as open for B5. The UI expects `POST /orders` to return
   `paymentStatus: 'paid'`, `orderStatus: 'confirmed'`, `availableActions: []` (refund allowed
   later as usual). Please confirm in this file and in tab 2.
2. **Return URL (F4):** the hosted checkout should return the browser to the web app's
   `/orders/:orderId` (an SPA route; the page polls until the webhook result is in), e.g.
   `PAYMENT_RETURN_URL=${WEB_ORIGIN}/orders/{orderId}`.
3. **Bundle size:** the root entry of `@fena/shared` also exports the OpenAPI generator, which
   pulls `z.toJSONSchema` into the browser bundle (about 40 kB gzip). Could it move to a
   subpath (`@fena/shared/openapi`) used by the API and the generate script?
4. Nice to have: the known `failureReason` values of payment attempts and refunds (for example
   `card_declined`, `insufficient_funds`) as an exported list, so the UI copy follows them.

**For DevOps:** please add `VITE_API_MOCKS=false` (with a comment) to `.env.example`.

## B2 — database, migrations, seed (Backend, 2026-12-04)

- Drizzle schema `apps/api/src/db/schema.ts`; SQL migrations in `infra/db/migrations`
  (`pnpm --filter @fena/api db:generate` after a schema change). `pnpm db:migrate` applies them
  under an advisory lock; `pnpm db:seed` is an idempotent upsert (rules in `infra/seed/README.md`).
- `infra/seed/data/{customers,products}.json` are **stand-ins** for the provided data, in the
  brief's exact shape; the real files can be dropped in unchanged. Tab 5 fixtures are in
  `infra/seed/fixtures.json`, loaded when `SEED_FIXTURES=1` or `NODE_ENV` is not `production`.
- The api build copies migrations and seed data to `apps/api/dist/assets`, so the image's
  `node dist/migrate.js && node dist/seed.js` works with the current Dockerfile (no change needed).
- Integration tests: global setup migrates `fena_test_template`; each Vitest worker clones
  `fena_test_w<pool id>` from it and resets to provided data + fixtures before each test.

**Requests to DevOps:**

1. `vitest.shared.ts`: the resolve conditions include `import`, which Vite also applies to
   `require()` inside CommonJS packages, so `pg` got the ESM build of `pg-pool` ("Class extends
   value [object Module]"). Please use `['@fena/source', 'module', 'node', 'development|production']`.
   Done by DevOps in D5a; the local copies (`apps/*/vitest.node.ts`) were removed in B6.
2. For end-to-end runs on the compose stack, set `SEED_FIXTURES=1` on the `migrate` service if the
   Playwright scenario needs the fixture customers (it runs with `NODE_ENV=production`).
3. pnpm reports `msgpackr-extract` (optional native speed-up of BullMQ) as an ignored build
   script; it is optional and BullMQ falls back to pure JS, so no change is needed.

## Gate B — contracts published (Backend, 2026-12-04)

`@fena/shared` (`packages/shared`) holds the whole HTTP contract; `@fena/domain` holds the pure
pricing, coupon, VAT, stock and state-machine logic. From now on every contract change is
announced here and in the commit message.

### How to use it (frontend)

- Add `"@fena/shared": "workspace:*"` to `apps/web/package.json` and import from `@fena/shared`
  (Zod comes with it). Vite already resolves the `@fena/source` condition, so no build is
  needed. The package is browser-safe: Zod and plain TypeScript only, no `node:` imports reachable
  from the entry point (request 3 of F1).
- Everything is exported from the entry point: `XxxSchema` (Zod) plus `type Xxx` (inferred) for
  every request and response, the enums as arrays and schemas (`ORDER_STATUSES`,
  `PAYMENT_STATUSES`, …), `ERROR_HTTP_STATUS`, `COUPON_REASON_CODES`, header names
  (`CUSTOMER_EMAIL_HEADER`, `IDEMPOTENCY_KEY_HEADER`, `REQUEST_ID_HEADER`), and `API_PREFIX`.
- `endpoints` is the contract as data: per operation `method`, full `path` (`:param` syntax, the
  same as MSW and Fastify), `headers` / `params` / `query` / `body` schemas, `responses` (status →
  schema) and the `errors` it may return. Helper types: `EndpointBody<'createOrder'>`,
  `EndpointQuery<…>`, `EndpointResponse<…>`; `buildPath(endpoints.getOrder.path, { orderId })`.
  Note `path` includes `/api/v1`; F1's `paths` are relative to it.
- `exampleProductList`, `exampleCustomerLookup`, `exampleOrderPreview`, `exampleOrder`,
  `exampleOrderList`, `exampleStartPayment`, `exampleRefund`: valid, internally consistent
  payloads (unit-tested against the schemas) to start mocks from.
- OpenAPI 3.1: `packages/shared/openapi.json` (generated by `pnpm --filter @fena/shared openapi`
  from the schemas; a unit test fails when it is stale), or `buildOpenApiDocument()` at runtime.

### Endpoints

All under `/api/v1` except `/webhooks/payments`, `/health` and `/ready` (kept at the root because
the compose health checks and `PAYMENT_WEBHOOK_URL` already use those paths).

| Operation        | Route                            | Headers                                             | Request                                                          | Success                                      | Errors (besides 429/500/503)                                                                                                        |
| ---------------- | -------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `listProducts`   | `GET /products`                  | –                                                   | query `ProductListQuery`                                         | 200 `ProductListResponse`                    | VALIDATION_ERROR                                                                                                                    |
| `getProduct`     | `GET /products/:productId`       | –                                                   | query `ProductListQuery`                                         | 200 `Product`                                | VALIDATION_ERROR, PRODUCT_NOT_FOUND                                                                                                 |
| `lookupCustomer` | `POST /customers/lookup`         | –                                                   | `CustomerLookupRequest`                                          | 200 `CustomerLookupResponse`                 | VALIDATION_ERROR, CUSTOMER_NOT_FOUND                                                                                                |
| `previewOrder`   | `POST /orders/preview`           | –                                                   | `OrderPreviewRequest`                                            | 200 `OrderPreviewResponse`                   | VALIDATION_ERROR, CUSTOMER_NOT_FOUND, PRODUCT_NOT_PURCHASABLE                                                                       |
| `createOrder`    | `POST /orders`                   | Idempotency-Key                                     | `CreateOrderRequest`                                             | 201 `Order` (200 on an idempotent replay)    | VALIDATION_ERROR, CUSTOMER_NOT_FOUND, IDEMPOTENCY_KEY_REUSED, PRICE_CHANGED, OUT_OF_STOCK, COUPON_REJECTED, PRODUCT_NOT_PURCHASABLE |
| `listOrders`     | `GET /orders`                    | X-Customer-Email                                    | query `cursor?`, `limit?` (1–50, default 20)                     | 200 `OrderListResponse`                      | VALIDATION_ERROR, CUSTOMER_NOT_FOUND                                                                                                |
| `getOrder`       | `GET /orders/:orderId`           | X-Customer-Email                                    | –                                                                | 200 `Order`                                  | VALIDATION_ERROR, ORDER_NOT_FOUND                                                                                                   |
| `startPayment`   | `POST /orders/:orderId/payments` | X-Customer-Email, Idempotency-Key                   | `StartPaymentRequest` (`{ testCard?: 'success' \| 'declined' }`) | 201 new / 200 resumed `StartPaymentResponse` | VALIDATION_ERROR, ORDER_NOT_FOUND, IDEMPOTENCY_KEY_REUSED, ORDER_NOT_PAYABLE, ORDER_EXPIRED, PAYMENT_PROVIDER_ERROR (502)           |
| `requestRefund`  | `POST /orders/:orderId/refund`   | X-Customer-Email, Idempotency-Key                   | `{}`                                                             | 202 `RefundResponse` (`{ refund, order }`)   | VALIDATION_ERROR, ORDER_NOT_FOUND, IDEMPOTENCY_KEY_REUSED, REFUND_NOT_ALLOWED                                                       |
| `updateVatRates` | `PUT /internal/vat-rates`        | X-Internal-Token (when `INTERNAL_API_TOKEN` is set) | `UpdateVatRatesRequest`                                          | 200 `UpdateVatRatesResponse`                 | VALIDATION_ERROR, UNAUTHORIZED                                                                                                      |
| `paymentWebhook` | `POST /webhooks/payments`        | Fena-Signature                                      | `PaymentWebhookEvent`                                            | 200 `WebhookAck`                             | VALIDATION_ERROR, INVALID_SIGNATURE                                                                                                 |
| `health`/`ready` | `GET /health`, `GET /ready`      | –                                                   | –                                                                | 200 `Health` / 200 or 503 `Readiness`        | –                                                                                                                                   |

Key shapes: `Order` has `orderNumber` (`FO-100042`), `orderStatus` + `paymentStatus`, `lines`
(`OrderLine` snapshots), `totals`, `coupon`, `createdAt`, `expiresAt`, `paidAt`,
`lastPaymentAttempt` (status and `failureReason` such as `card_declined`), `refund` (latest
customer refund with `failureReason`), `automaticRefund` (latest refund of a late or duplicate
payment) and `availableActions` (`'pay' | 'refund'`, computed by the
API; an overdue order never offers `pay`). Money is always an integer `…Minor` field in the
order's `currency`. Timestamps are ISO 8601 strings.

### Errors

Every non-2xx body is **flat**: `{ code, message, requestId, details? }` (schema `ApiErrorSchema`,
type `ApiError`, discriminated on `code`; this matches F1's `isApiErrorBody`). `details` is
present exactly for these codes (`ERROR_CODES_WITH_DETAILS`):

| Code                                                   | Status | `details`                                                                            |
| ------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------ |
| VALIDATION_ERROR                                       | 400    | `{ issues: [{ path, message }] }`                                                    |
| PRICE_CHANGED                                          | 409    | `{ preview: OrderPreviewResponse }` (new figures and new `expectedTotal`)            |
| OUT_OF_STOCK                                           | 409    | `{ productIds }`                                                                     |
| ORDER_NOT_PAYABLE / ORDER_EXPIRED / REFUND_NOT_ALLOWED | 409    | `{ orderStatus, paymentStatus }`                                                     |
| COUPON_REJECTED                                        | 422    | `{ couponCode, reason: CouponReasonCode }`                                           |
| PRODUCT_NOT_PURCHASABLE                                | 422    | `{ products: [{ productId, reason: 'UNKNOWN_PRODUCT' \| 'NO_PRICE_IN_CURRENCY' }] }` |
| RATE_LIMITED                                           | 429    | `{ retryAfterSeconds }` (and a `Retry-After` header)                                 |

Without details: UNAUTHORIZED 401, INVALID_SIGNATURE 401, CUSTOMER_NOT_FOUND 404,
ORDER_NOT_FOUND 404, PRODUCT_NOT_FOUND 404, NOT_FOUND 404, IDEMPOTENCY_KEY_REUSED 409,
INTERNAL_ERROR 500, PAYMENT_PROVIDER_ERROR 502, SERVICE_UNAVAILABLE 503. F1's provisional
`INVALID_ORDER_STATE` does not exist: use ORDER_NOT_PAYABLE, ORDER_EXPIRED and
REFUND_NOT_ALLOWED. `apiError(code, message, details?, requestId?)` builds valid bodies (for
mocks too).

Coupon reason codes (`COUPON_REASON_CODES`), checked in this order, first failure wins:
INVALID_COUPON, EXPIRED, NOT_STARTED, USAGE_LIMIT_REACHED or COUPON_RESERVED (no use left but one is
only held by an open unpaid order), CATEGORY_MISMATCH,
MIN_SUBTOTAL_NOT_MET; COUPON_NOT_FOUND = not this customer's code.

### Mock Service Worker handlers from the schemas

Use the registry for method and path, validate the request with its schema, and parse every mock
response with the response schema, so a mock that drifts from the contract fails the test:

```ts
import { http, HttpResponse } from 'msw';
import { apiError, endpoints, exampleOrder, type Order } from '@fena/shared';

const route = (path: string) => `*${path}`; // any origin; path already includes /api/v1

export const handlers = [
  http.get(route(endpoints.getOrder.path), ({ params, request }) => {
    const headers = endpoints.getOrder.headers.safeParse(Object.fromEntries(request.headers));
    if (!headers.success) {
      return HttpResponse.json(apiError('VALIDATION_ERROR', 'Missing header', { issues: [] }), {
        status: 400,
      });
    }
    const order: Order = { ...exampleOrder, id: String(params.orderId) };
    return HttpResponse.json(endpoints.getOrder.responses[200].parse(order));
  }),
  http.post(route(endpoints.createOrder.path), async ({ request }) => {
    const body = endpoints.createOrder.body.safeParse(await request.json());
    if (!body.success) {
      const issues = body.error.issues.map((i) => ({
        path: i.path.map(String),
        message: i.message,
      }));
      return HttpResponse.json(apiError('VALIDATION_ERROR', 'Invalid body', { issues }), {
        status: 400,
      });
    }
    return HttpResponse.json(endpoints.createOrder.responses[201].parse(exampleOrder), {
      status: 201,
    });
  }),
];
```

Error statuses come from `ERROR_HTTP_STATUS[code]`. Typed client signatures:
`(body: EndpointBody<'createOrder'>) => Promise<EndpointResponse<'createOrder'>>`, and parse the
response with the endpoint's response schema to get the same guarantee at runtime.

### Behaviour the UI can rely on (decisions made in B1)

1. **Preview never fails on a coupon.** A rejected coupon comes back as
   `coupon: { status: 'rejected', reason }` with totals computed without it; `couponOptions` gives
   every one of the customer's coupons with `eligible`, `reason` and the discount it would give on
   this basket (for the selector). Create with a rejected coupon is 422 COUPON_REJECTED. Preview
   lines carry `insufficientStock` (create would be 409 OUT_OF_STOCK).
2. **Customer lookup** returns each coupon's rules, `usesRemaining` and a basket-independent
   `unavailableReason` (INVALID_COUPON, EXPIRED, NOT_STARTED, USAGE_LIMIT_REACHED, COUPON_RESERVED or
   null).
3. **Lines**: repeated products are merged; a merged quantity above 99 is a 400 (not clamped);
   at most 50 distinct lines. Email is neither trimmed nor lowercased (exact match).
4. **Statuses**: order status is derived from payment status (`pending→open`,
   `paid→confirmed`, `refund_pending→confirmed`, `refunded→refunded`, `expired→cancelled`).
5. **Catalogue**: `stockLevel` is `in_stock`, `low` (5 or fewer), `out_of_stock` or `backorder`;
   `purchasable` + `unavailableReason` (`NO_PRICE_IN_CURRENCY`, `OUT_OF_STOCK`);
   `unitGrossEstimateMinor` is the VAT-inclusive estimate for the delivery country. Added
   `GET /products/:productId` (same shape), matching the per-product cache key of tab 4 §6.
6. **Payment start** returns `resumed: true` with the open checkout's URL instead of a second
   intent; the `testCard` shortcut preselects the card on the checkout page.

### Spec ambiguities resolved (domain)

- Coupon discount = eligible net subtotal × percentage, rounded half-up **once for the order**,
  capped at `maxDiscountMinor`, then spread over eligible lines by net with largest-remainder
  rounding (ties to the earlier line). Per-line rounding would not add up to the order discount.
- Validity window is half-open: valid from `validFrom` (inclusive) until `validUntil`
  (exclusive); at `validUntil` the reason is EXPIRED.
- Percentages may have up to two decimals (12.5%). Invalid coupon data → INVALID_COUPON (a reason
  code added to tab 4's list): percentage outside 1–100 or with more decimals, `maxUses` < 1,
  `maxDiscountMinor` < 1, negative `minSubtotalMinor`, or `validFrom` ≥ `validUntil`.
- VAT rate lookup: `validFrom` inclusive, `validTo` exclusive; overlapping rows → the latest
  `validFrom` wins; no row → `null` (the API then uses the last known rate or answers 503).
- A 100% coupon gives a zero total. **Decided (coordinator, B4):** `POST /orders` confirms it at
  once, in the creation transaction, with the side effects of a successful payment (stock
  deducted, coupon redeemed, `completedOrdersCount` +1, `OrderPaid` outbox event): it comes back
  `confirmed`/`paid` with `availableActions: []` (no checkout, no expiry job, and no refund,
  since nothing was charged).
- `refund_pending → paid` on permanent refund failure is in the state machine; `paid`,
  `refund_pending` and `refunded` orders receiving another success are "duplicate payment,
  auto-refund".
- Only `OrderPaid` goes through the outbox for now (the email). Expiry's `cancel-intent` and the
  refund job are queued after commit; B6 may move them to the outbox.
- `PUT /internal/vat-rates` requires `X-Internal-Token` only when `INTERNAL_API_TOKEN` is set
  (tab 4 says unauthenticated; DevOps added the variable).
- The webhook signature format (`Fena-Signature: t=…,v1=…`, HMAC-SHA256) and its unit test
  belong with payment-sim in B3; the webhook schema is backend-internal until then.

### Answers to F1's requests

1. Done (codes, reason codes and HTTP statuses exported; body shape aligned to flat).
2. Done: `PRICE_CHANGED.details.preview` is a full `OrderPreviewResponse` incl. `expectedTotal`.
3. Done: browser-safe entry point.
4. Will be in B4: `X-Request-Id` on every response (also `requestId` in error bodies); CORS
   allows `Content-Type`, `X-Customer-Email`, `Idempotency-Key` and exposes `X-Request-Id`.
5. Agreed: same key + same body returns the first result (create 200, pay 200), same key +
   different body is 409 IDEMPOTENCY_KEY_REUSED.

## F1 — web app shell and API client (Frontend, 2026-12-04)

`apps/web` is now Vite 8 + React 19 + TypeScript + Tailwind CSS 4 + React Router 8 (data router)

- TanStack Query 5, tested with Vitest (jsdom) + Testing Library. `pnpm --filter @fena/web build`
  still emits `apps/web/dist/` (index.html + `assets/`) for the nginx image; the `/assets/` and SPA
  fallback rules in `infra/docker/nginx-web.conf` fit the build as is.

* **Routes:** `/` start (email), `/products`, `/cart`, `/orders`, `/orders/:orderId`; all but `/`
  need a customer in the session and redirect to `/` otherwise. Screens are placeholders until F2/F3.
* **API base URL:** `VITE_API_URL` when set (the Docker build arg, absolute), otherwise the
  same-origin `/api/v1`. `vite` and `vite preview` proxy `/api` to `API_PROXY_TARGET` or
  `http://localhost:${API_PORT:-3000}`, so leaving `VITE_API_URL` empty in `.env` avoids CORS in dev.
* **Client** (`apps/web/src/api/client.ts`): `customer: true` adds `X-Customer-Email` from the
  session store (never in a URL); create order, start payment and refund pass an `Idempotency-Key`
  held per customer action (`useIdempotencyKey`, reused on retries, reset when the body changes);
  every failure becomes `ApiError { status, code, userMessage, body, requestId }`.
* **Session:** `sessionStorage` key `fena.session.v1` holds `{ email, customer }`. Switching the
  customer clears it and the query cache.
* **Vitest:** `apps/web/vitest.config.ts` extends the Vite config (jsdom, `src/**/*.test.{ts,tsx}`)
  instead of `unitConfig`, which is Node-only and `*.ts`-only.

**Requests to the backend (for gate B):**

1. Every error body is `{ code, message, ...details }`. Please export the error codes and the 422
   reason codes (coupon, price rules) as constants from `@fena/shared`; the provisional table in
   `apps/web/src/api/errors.ts` is aligned with them at gate B.
2. `409 PRICE_CHANGED` should carry the new preview figures and the new `expectedTotal`, so the
   review can be shown again without another preview call.
3. Keep `@fena/shared` browser-safe: Zod and types only, no `node:` imports or server
   dependencies in anything reachable from its entry point (Vite bundles it).
4. Send `x-request-id` on responses. For the cross-origin mode (absolute `VITE_API_URL`), CORS
   must allow the request headers `Content-Type`, `X-Customer-Email`, `Idempotency-Key` and expose
   `x-request-id`.
5. Idempotency: the same key with the same body returns the first result (create, pay, refund);
   the web app sends a new key whenever the body changes (for example after `PRICE_CHANGED`).

**Notes for DevOps:**

1. Root `eslint.config.js` has a clearly marked `apps/web` block (react-hooks
   `recommended-latest`, react-refresh `vite`), and the root `devDependencies` gained
   `eslint-plugin-react-hooks` and `eslint-plugin-react-refresh` (the root config must resolve
   them). Please keep or move them as you prefer.
2. No change needed for the container: nginx serves static files only, so the image keeps using
   the absolute `VITE_API_URL` build arg. The `e2e/` package comes in F5.

## DevOps deviations from the plan (2026-12-04)

| Plan says                                                                                                   | What was built                                                                                                                                              | Why                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Tab 5: the shared Postgres container hosts `fena_test`; tab 6 D4: test Postgres on tmpfs with its own ports | Both: dev Postgres has `fena_test` + `fena_test_template`; the Compose test profile adds `postgres-test` on tmpfs (5433) and its own Redis pair (6381/6382) | Compose mode (CI, `pnpm test:integration`) is fast and never touches dev data; `TEST_INFRA=external` uses the dev containers or native services |
| D2/D3: simulators listed with the app containers                                                            | payment-sim and email-sim are in the default Compose set; api, worker, web and migrate are behind profile `app`                                             | Apps run on the host in development and need the simulators running in Docker                                                                   |
| D4: test profile as a separate file                                                                         | `docker-compose.test.yml` includes `docker-compose.yml`                                                                                                     | Valid on its own (`docker compose -f docker-compose.test.yml config`) and shares the simulator containers instead of duplicating them           |
| D1: push `dev`                                                                                              | Branches exist locally only                                                                                                                                 | Pushing is done outside this agent's task                                                                                                       |
| D1: Node LTS pinned                                                                                         | Node 22 (`.nvmrc`, `engines >=22.12 <23`); TypeScript 5.9, not 7                                                                                            | Requested Node 22; typescript-eslint supports TypeScript below 6.1                                                                              |
| D5: CI on pushes to `dev`                                                                                   | Also on `main` and manual dispatch                                                                                                                          | Cheap, and `main` gets the same check at the final merge                                                                                        |
| Tab 5: end-to-end on the full stack                                                                         | `pnpm test:e2e` runs the `app` profile against the development database and volumes                                                                         | Same stack as the final check; the seed is idempotent                                                                                           |

## D5 — CI (DevOps, 2026-12-04)

`.github/workflows/ci.yml` runs on every push to `dev` (and `main`, and by hand):

1. **checks**: `pnpm install --frozen-lockfile`, `lint`, `typecheck`, `test`, `build`, and
   `docker compose config` for both compose files.
2. **integration** (after checks): `pnpm test:integration` on the Compose test profile;
   container logs are printed on failure.
3. **e2e** (after integration): skipped until the repository variable `RUN_E2E` is set to
   `true` (do this at gate D). Installs Playwright Chromium for `e2e/`, runs `pnpm test:e2e`,
   uploads `e2e/playwright-report`.

Rule from tab 6: a merge that turns `dev` red is fixed by whoever merged it, before anything
else. Run `pnpm lint && pnpm typecheck && pnpm test` (and `pnpm test:integration`) before merging.

## D4 — test environment (DevOps, 2026-12-04)

- `docker-compose.test.yml` includes `docker-compose.yml` (same project `fena`) and adds, under
  profile `test` on network `fena-test`: `postgres-test` (tmpfs, fsync off, same init script,
  port 5433), `redis-cache-test` (6381) and `redis-queue-test` (6382, tmpfs) with the same
  Redis configs. payment-sim and email-sim are the shared development containers.
- `pnpm test:integration` (`scripts/test-integration.mjs`) runs every package's
  `test:integration` script one package at a time (they share the template database).
  - `TEST_INFRA=compose` (default): starts the test services and simulators, waits for health,
    runs, then removes only the containers it started. `KEEP_TEST_INFRA=1` keeps them.
  - `TEST_INFRA=external`: waits for already-running services and runs. Used in this workspace
    with the native services (no Docker), or on Windows against `docker compose up` (the dev
    Postgres also has `fena_test` and `fena_test_template`).
  - Arguments after `--` go to every package's test command.
- Environment the test process receives (the backend's test setup should read these):

  | Variable                                     | compose mode                     | external mode default                                               |
  | -------------------------------------------- | -------------------------------- | ------------------------------------------------------------------- |
  | `TEST_DATABASE_URL` (= `DATABASE_URL`)       | `...@localhost:5433/fena_test`   | `...@localhost:5432/fena_test`                                      |
  | `TEST_TEMPLATE_DATABASE_URL`                 | `...:5433/fena_test_template`    | `...:5432/fena_test_template`                                       |
  | `TEST_REDIS_CACHE_URL` (= `REDIS_CACHE_URL`) | `redis://localhost:6381/1`       | `redis://localhost:6379/1`                                          |
  | `TEST_REDIS_QUEUE_URL` (= `REDIS_QUEUE_URL`) | `redis://localhost:6382/1`       | `redis://localhost:6380/1`                                          |
  | `PAYMENT_PROVIDER_URL`, `EMAIL_PROVIDER_URL` | `http://localhost:4001`, `:4002` | same                                                                |
  | `TEST_WEBHOOK_HOST`                          | `host.docker.internal`           | `localhost`                                                         |
  | `NODE_ENV`                                   | `test`                           | `test`                                                              |
  | `ORDER_EXPIRY_MS`, `SWEEPER_INTERVAL_MS`     | `2000`, `1000`                   | same (`TEST_ORDER_EXPIRY_MS` / `TEST_SWEEPER_INTERVAL_MS` override) |

  `TEST_WEBHOOK_HOST` is the host name simulators use to reach the test API process: register
  simulator accounts with `http://${TEST_WEBHOOK_HOST}:<test server port>/webhooks/payments`.
  In external mode the script only warns when a simulator is unreachable.

- `pnpm test:e2e` (`scripts/test-e2e.mjs`): skips with a message until `e2e/package.json`
  exists. Frontend: give the e2e package a `test:e2e` script; it receives `E2E_BASE_URL`,
  `E2E_API_URL`, `E2E_PAYMENT_SIM_URL`, `E2E_EMAIL_SIM_URL`. Compose mode starts the full stack
  (`--profile app`, development database and volumes) and removes the containers it started;
  `TEST_INFRA=external` uses a running stack.
- Vitest configs: `vitest.shared.ts` exports `unitConfig` and `integrationConfig`; each package's
  `vitest.config.ts` / `vitest.integration.config.ts` re-exports one of them. Do not re-set
  `include`/`exclude` through `mergeConfig` (it concatenates arrays).

## Gate A — infrastructure ready (DevOps, 2026-12-04)

`pnpm install` and `pnpm build` work on an empty workspace; lint, typecheck and test scripts
exist and pass; `docker compose up` starts Postgres (with `fena_dev`, `fena_test`,
`fena_test_template`), `redis-cache` and `redis-queue` with health checks. Branch: `dev`.

### Ports

| Service                   | Host port | In-network address |
| ------------------------- | --------- | ------------------ |
| web                       | 5173      | `web:8080`         |
| api                       | 3000      | `api:3000`         |
| worker (health only)      | 3001      | `worker:3001`      |
| payment-sim               | 4001      | `payment-sim:4001` |
| email-sim (API and inbox) | 4002      | `email-sim:4002`   |
| postgres                  | 5432      | `postgres:5432`    |
| redis-cache               | 6379      | `redis-cache:6379` |
| redis-queue               | 6380      | `redis-queue:6379` |
| postgres (test profile)   | 5433      | —                  |
| redis-cache (test)        | 6381      | —                  |
| redis-queue (test)        | 6382      | —                  |

### Environment variables

All in `.env.example` (copy to `.env`). Apps must read every address from the environment and
validate it at startup (tab 4, section 13). Names the backend should use:

| Variable                                                                                                             | Used by               | Notes                                                                 |
| -------------------------------------------------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                       | api, worker, migrate  | `postgres://fena:fena@localhost:5432/fena_dev`                        |
| `TEST_DATABASE_URL`, `TEST_TEMPLATE_DATABASE_URL`                                                                    | integration tests     | `fena_test`, `fena_test_template` (role `fena` has CREATEDB)          |
| `REDIS_CACHE_URL`, `REDIS_QUEUE_URL`                                                                                 | api, worker           | db index 0                                                            |
| `TEST_REDIS_CACHE_URL`, `TEST_REDIS_QUEUE_URL`                                                                       | integration tests     | db index 1 + per-worker key prefixes                                  |
| `API_PORT`, `WORKER_HEALTH_PORT`                                                                                     | api, worker           | listen ports (no generic `PORT`, so one `.env` serves every host app) |
| `PAYMENT_SIM_PORT`, `EMAIL_SIM_PORT`                                                                                 | simulators            | listen ports                                                          |
| `WEB_ORIGIN`, `INTERNAL_API_TOKEN`                                                                                   | api                   | CORS origin; token for the internal VAT endpoint                      |
| `ORDER_EXPIRY_MS`, `SWEEPER_INTERVAL_MS`                                                                             | api, worker           | 600000 / 30000 in dev; 2000 / 1000 in tests                           |
| `CATALOGUE_CACHE_TTL_SECONDS`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`                                              | api                   |                                                                       |
| `PAYMENT_PROVIDER_URL`, `PAYMENT_PROVIDER_PUBLIC_URL`                                                                | api, worker           | server-to-server base URL vs browser checkout base URL                |
| `PAYMENT_PROVIDER_API_KEY`, `PAYMENT_WEBHOOK_SECRET`                                                                 | api, worker           | development account on payment-sim                                    |
| `PAYMENT_WEBHOOK_URL`                                                                                                | payment-sim (compose) | `http://host.docker.internal:3000/webhooks/payments`                  |
| `PAYMENT_RETURN_URL`                                                                                                 | api                   | browser return after checkout                                         |
| `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_API_KEY`, `EMAIL_FROM`                                                         | worker                | development account on email-sim                                      |
| `PAYMENT_SIM_DATA_DIR`, `EMAIL_SIM_DATA_DIR`                                                                         | simulators            | `/data` in containers (named volume); state files go here             |
| `PAYMENT_SIM_PUBLIC_URL`, `PAYMENT_SIM_DEV_API_KEY`, `PAYMENT_SIM_DEV_WEBHOOK_SECRET`, `PAYMENT_SIM_DEV_WEBHOOK_URL` | payment-sim           | dev account upserted at every startup                                 |
| `EMAIL_SIM_DEV_API_KEY`                                                                                              | email-sim             | dev account upserted at every startup                                 |
| `VITE_API_URL`                                                                                                       | web                   | `http://localhost:3000/api/v1`; Vite reads the root `.env` (`envDir`) |
| `TEST_INFRA`, `KEEP_TEST_INFRA`                                                                                      | test scripts          | `compose` (default) or `external`; `1` keeps test containers running  |

The simulator variable names are a proposal; the backend may rename them — add a note here and
DevOps updates `.env.example` and `docker-compose.yml`.

### Commands

```bash
pnpm install
pnpm infra:up            # docker compose up -d --build --wait (infra + simulators)
pnpm dev                 # api, worker, web on the host
pnpm build | lint | typecheck | test
pnpm test:integration    # Compose test profile (or TEST_INFRA=external)
pnpm test:e2e            # full stack in containers + Playwright
pnpm db:migrate | db:seed
pnpm stack:up            # docker compose --profile app up -d --build --wait
pnpm infra:native [up|status|down]   # no-Docker mode (Linux)
```

### No-Docker mode (cloud workspace, Linux without a Docker daemon)

`pnpm infra:native` (`scripts/native-infra.mjs`) runs the same infrastructure on native
PostgreSQL 16 and `redis-server` 7, from the same files the containers use:

- starts cluster `16/main` (`pg_ctlcluster`) and applies `infra/postgres/init/01-init.sql`
  (idempotent: role `fena`/`fena` with CREATEDB, `fena_dev`, `fena_test`, `fena_test_template`
  marked as template);
- starts `redis-server infra/redis/redis-cache.conf --port 6379` and
  `redis-server infra/redis/redis-queue.conf --port 6380` (bound to 127.0.0.1, state and logs in
  `.native-infra/`, git-ignored);
- prints a status check (databases present, `maxmemory-policy` and `appendonly` as expected).
  `pnpm infra:native status` re-checks; `pnpm infra:native down` stops everything.

The ports match the Compose dev ports, so the `.env.example` values work unchanged. In this
workspace the services are already running. Use:

```bash
DATABASE_URL=postgres://fena:fena@localhost:5432/fena_dev
TEST_DATABASE_URL=postgres://fena:fena@localhost:5432/fena_test
TEST_TEMPLATE_DATABASE_URL=postgres://fena:fena@localhost:5432/fena_test_template
REDIS_CACHE_URL=redis://localhost:6379/0
REDIS_QUEUE_URL=redis://localhost:6380/0
TEST_REDIS_CACHE_URL=redis://localhost:6379/1
TEST_REDIS_QUEUE_URL=redis://localhost:6380/1
TEST_INFRA=external pnpm test:integration
```

Simulators have no native service: in no-Docker mode run them on the host with `pnpm dev:sims`
(ports 4001 and 4002) before integration tests that need them.

### Conventions the other agents must know

- **ESM + NodeNext.** Every package is `"type": "module"`; relative imports in Node packages need
  a `.js` extension (`import { x } from './x.js'`). The web app uses bundler resolution.
- **Workspace packages resolve to source.** `packages/*` export `"@fena/source": "./src/index.ts"`
  next to `types`/`default` (dist). `tsc` typecheck, Vitest (`vitest.shared.ts`), `tsx`
  (`--conditions=@fena/source`) and Vite (`resolve.conditions`) use the sources, so nothing must
  be built first. `pnpm build` uses `tsconfig.build.json` (no custom condition) and emits `dist/`.
  New packages should copy this layout.
- **Build contract for containers.** Node apps build to `dist/` and start with
  `node dist/index.js`; the api also ships `dist/migrate.js` and `dist/seed.js`, which the
  one-shot `migrate` compose service runs before api and worker start. Keep these entry points.
  Runtime dependencies must be in `dependencies` (the image is `pnpm deploy --prod`).
- **Health endpoints.** Compose health checks call `GET /ready` on the api and `GET /health` on
  worker, payment-sim and email-sim. The placeholders already answer them.
- **Tests.** Unit tests: `src/**/*.test.ts` or `test/**/*.test.ts` (`pnpm test`). Integration
  tests: `*.int.test.ts`, run by each package's `test:integration` script
  (`vitest.integration.config.ts`), which `pnpm test:integration` calls with the TEST_* env set.
- **Native modules.** pnpm 10 blocks install scripts; add packages such as `better-sqlite3` to
  `onlyBuiltDependencies` in `pnpm-workspace.yaml` (ask DevOps, or note it here). Node 22's
  built-in `node:sqlite` avoids the native build entirely.
- **ESLint.** One root flat config (`eslint.config.js`), type-aware. Frontend: request the React
  plugins block here and DevOps adds it, or add it yourself in a clearly marked `apps/web` block.
- **Placeholders.** `apps/*/src/index.ts`, `apps/api/src/{migrate,seed}.ts`,
  `apps/web/src/main.ts`, `packages/*/src/index.ts` and the two scaffold smoke tests
  (`packages/shared/src/index.test.ts`, `apps/api/test/workspace.test.ts`) are placeholders:
  replace or delete them freely.
