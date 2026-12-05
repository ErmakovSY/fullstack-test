# AI usage

## Summary

AI (Claude) was used for the whole project, with a human product owner making the decisions and
reviewing the results.

1. **Planning in a shared document.** The brief was expanded with AI into a planning document:
   an analysis of the brief, edge cases, the tech stack and architecture, per-module details, the
   test strategy and an implementation plan. The product owner answered the open questions there
   (exact email match, single-use coupons, refunds release the coupon, 99 units per line, and
   so on); each answer is marked as a decision and is the specification.
2. **Three role agents with gates.** A DevOps architect, a backend builder and a frontend builder
   worked in parallel on their own branches and paths, merging into `dev` themselves. They waited
   only at four gates (infrastructure ready, contracts published, order and payment flow live,
   backend complete) and coordinated through `docs/handoff.md`, where requests to another agent's
   area were written and answered.
3. **Review steps.** Every step ended with lint, typecheck and tests passing on the merged
   result; agents smoke-tested what they built against the real stack, and a clean clone was set
   up from the README alone at the end. A coordinator reviewed each hand-over and sent follow-up
   requests.

Representative examples (details in the entries below):

- **A test caught a rounding trap before it shipped.** Rounding the coupon discount per line was
  rejected with a worked example (3 × 105 at 10% gives 33 per line but 32 for the order); the
  discount is rounded once and allocated by largest remainder, and a unit test keeps the example.
- **Cross-agent fix through the hand-over log.** The backend found that the shared Vitest config
  made `pg` load an ESM build under test ("Class extends value [object Module]"), used a local
  workaround and wrote a request in `handoff.md`; the DevOps agent fixed the shared config and
  verified it with the 62 API integration tests.
- **Verifying instead of trusting.** Agents checked package versions in the registry rather than
  from memory (TypeScript was pinned to 5.9 because the latest major is not supported by
  typescript-eslint), and a smoke run showed a job retrying a permanent provider 404 eight times,
  which led to treating permanent provider errors as final.

## Entries per step

Representative prompts, what was accepted, and what was corrected. Each agent added entries as it
went. Newest entries first.

---

## Frontend builder — F5: refunds, Playwright end to end, responsive check

**Representative prompt.** "Gate D is live. Wire the refund with pending, refunded and failed
states; write tab 5's end-to-end scenario in Playwright, runnable with `pnpm test:e2e`, and run it
green on the real stack here; check the layout at phone, tablet and desktop widths."

**What the AI did.**

- Read tab 5 and the email-sim inbox routes before writing the scenario, and asserted on what the
  customer sees: the declined card preselected on the hosted page, the decline message, the
  paid badges, the email in the inbox (subject, order number, total, coupon) and the refunded
  order in the list.
- Made the scenario repeatable: it picks the first usable fixture coupon, because an interrupted
  run leaves a single-use coupon reserved until its order expires.
- Turned the responsive check into a test (no sideways scrolling, the right navigation per
  width) with screenshots attached to the report, and reviewed the screenshots.
- Used the installed Chrome (`E2E_BROWSER_CHANNEL=chrome`) because Playwright's browser download
  was not needed here; CI and Windows use Playwright's Chromium.

**Corrections made during the step.**

- The first run failed on selectors, not the app: `getByLabel('Quantity of …')` also matched the
  "Decrease/Increase quantity of …" buttons, and the navigation name "Main" also matched "Main
  mobile". Both now use exact names.
- A mock helper that shortened the refund delay leaked into later tests; `reset()` restores it.

## Frontend builder — F4: real API and hosted checkout

**Representative prompt.** "Gate C is live. Switch the app from the mocks to the API, redirect
to the hosted checkout and back with the success/declined shortcuts, use the exported failure
reasons, and walk the flow on the real stack: lookup, products, cart with a coupon, order,
declined payment, successful payment, order paid. Pay needs a new idempotency key per click."

**What the AI did.**

- Changed Pay from "one key per request body" to "one key per click", keeping one automatic
  retry with the same key for network errors, and tested both (different keys for two clicks,
  the same key for the retry).
- Read payment-sim's return link (`redirect_status` is the intent status) and made the order
  page show a "confirming" state and poll faster after the return.
- Drove the real stack with headless Chrome through payment-sim's hosted page (checked that the
  declined card is preselected), and checked the resumed checkout with two API calls.
- Reused the simulators another agent had already started instead of starting a second pair on
  the same ports, and stopped only the processes it started.

**Corrections made during the step.**

- The first walkthrough failed on a second run: the first run's pending order still reserved the
  customer's single-use coupon, so the selector correctly disabled it. The walkthrough switched
  to a fixture customer with unused coupons; no code change.

## Frontend builder — F2 and F3: screens on mocks

**Representative prompt.** "Gate B is published. Replace the provisional types with
`@fena/shared`, build MSW handlers from the endpoint registry so mocks cannot drift, and build
the start, products, cart/review, orders list and order detail screens: coupon reasons from the
preview, PRICE_CHANGED re-review, actions per state, polling and an expiry countdown. Test the
important behaviours."

**What the AI did.**

- Read MSW 3's package before using it (new `msw/vite` plugin and `virtual:msw` network API,
  `onUnhandledFrame` instead of `onUnhandledRequest`), instead of writing MSW 2 code from memory.
- Generated the handlers from `endpoints`: request validation and response parsing with the
  contract schemas, so a mock that drifts fails the test that uses it.
- Priced mock baskets with the real `@fena/domain` functions instead of re-implementing VAT,
  coupon allocation and stock rules in the mocks.
- Made the idempotency key depend on the request body, so a retry reuses it and a resubmission
  after PRICE_CHANGED (new `expectedTotal`) automatically gets a new one.
- Checked the screens in a headless browser at phone and desktop widths, on the mocks, through
  the decline, retry, pay and refund flow.

**Corrections made during the step.**

- A test found that after a failed Pay (`ORDER_EXPIRED`) the refetched order removed the actions
  box together with the error explaining why; the error now stays visible.
- The browser check showed the Pay button below all the lines on phones; the layout now puts
  status and payment first on small screens.
- Paying redirected with a full page load, which wiped the in-memory mock backend. The mocks now
  resolve simulated webhooks lazily on read (no timers) and persist in `sessionStorage` in the
  browser.
- One expected total in a test was miscalculated by hand (the coupon only applied to the
  electronics line); the code was right and the test was corrected.

## Backend builder — B6 and B7: worker, refunds, hardening

**Representative prompt.** "B6 and B7: the worker with the outbox relay, expiry job and sweeper,
checkout cancellation, email worker with retries honouring Retry-After, the reconciler, the refund
endpoint and worker; then the remaining tab 5 tests, rate limiting in Redis, graceful shutdown and
health. Hand over gate D."

**What the AI did.**

- Kept one codebase for two processes: job code lives in the API package behind a library entry
  (`@fena/api/lib`), and the worker only wires queues, schedules, health and shutdown.
- Wrote the crash scenarios as real crashes at the dangerous moment (after the provider accepted
  the email, after the relay queued the job) through test-only hooks, then asserted on the
  simulator's inbox that exactly one email went out.
- Smoke-tested the built worker (`node dist/index.js`) and the whole host stack (pay, email,
  refund) before handing over.

**Corrections made during the step.**

- The relay passed a JavaScript array to `ANY(...)`; Drizzle expands arrays into a parameter
  list, so marking events published failed. The test exposed it, and also showed the job id
  absorbing the duplicate publish, as designed. Replaced by an explicit `IN (...)` list.
- The rate limiter let requests through right after start-up: the cache client fails fast while
  still connecting (offline queue off), and the limiter fails open. Added `Cache.ready()`, awaited
  at start-up.
- The smoke run showed `cancel-intent` retrying a permanent 404 eight times; permanent provider
  errors now end the job with a warning.
- Two hand-computed email totals in a test were wrong;
  corrected from the domain calculation.
- A test file started a second stack sharing the first one's database and queues, so the first
  stack's relay would have published the events the test drives by hand; moved to its own file.

## Backend builder — B2 to B5: database, simulators, orders and payments

**Representative prompt.** "Continue with B2 to B5: Drizzle schema and migrations with the partial
unique indexes, idempotent seed import, payment-sim and email-sim per tab 3, adapters with
contract tests, the Orders API and the payment flow, with integration tests for the tab 5
scenarios that do not need the worker. Merge each step into dev."

**What the AI did.**

- Made every state change table-driven: one `applyOrderEvent` applies a row of the domain's
  side-effects table (conditional status update, stock in ascending product order, coupon,
  counters, outbox), so payment, expiry, zero-total orders and refunds share one code path.
- Wrote concurrency tests that fire real requests in parallel (last item, last coupon use,
  opposite lock order, double submit, three Pay clicks) and a pay-vs-expire race repeated six
  times with both outcomes checked.
- Checked BullMQ 6's new connection API and release dates in the registry before pinning
  versions (the newest release was one day old, so an older one was pinned).
- Smoke-tested the documented curl flow against the real server before writing the hand-over.

**Corrections made during the step.**

- `vitest.shared.ts` resolved `pg`'s internal `require('pg-pool')` to the ESM build ("Class extends
  value [object Module]"); bisected to the `import` resolve condition, worked around in the backend
  packages and requested the fix from DevOps.
- The migration runner held one pooled connection for the advisory lock and deadlocked with a
  pool of one; documented that it needs two.
- The first order-list cursor carried a JavaScript `Date`, which loses Postgres's microseconds and
  could skip rows; replaced by an id cursor compared in SQL.
- A test's hand-computed coupon total was off by one (199.4 rounds to 199); the API was right
  and answered `PRICE_CHANGED`, the test now takes the total from the preview.
- Merging B3 into `dev` raced with the frontend's merge; the merge was aborted at once and redone
  after merging `dev` into the branch, and every later merge first checks that `dev` has not moved.

## Backend builder — B1: contracts and domain logic

**Representative prompt.** "Step B1 per tab 6: Zod schemas and types for every endpoint in tab 4
section 12, status enums, error and reason codes, OpenAPI from the schemas; `calculateOrder`,
`evaluateCoupon`, integer VAT, the state machine and the side-effects table of tab 2 section 5,
with full unit tests. No I/O in the domain package."

**What the AI did.**

- Read the specification tabs and the provided data structures first (string ids, nullable
  categories, optional prices), then wrote the contract as data: an endpoint registry that drives
  the OpenAPI document and the frontend's mocks, instead of a hand-written spec that could drift.
- Probed the installed Zod 4 API (`toJSONSchema`, registries, `$defs` output) with a throwaway
  script before relying on it, so the OpenAPI generator needs no extra dependency.
- Wrote the side-effects table as data and a test that restates the specification's table row by
  row, plus a test that every status change in it is a legal state-machine transition.
- Added property-style tests with a seeded PRNG (1 000 random baskets, 500 random allocations)
  on top of the hand-picked rounding cases.

**Corrections made during the step.**

- The first error envelope was `{ error: { code, … } }`. After merging `dev`, the frontend's F1
  client turned out to read a top-level `code`; the envelope was changed to a flat
  `{ code, message, requestId, details? }` before publishing gate B, with a test pinning it.
- Rounding the coupon discount per line was considered and rejected with a worked example
  (3 × 105 at 10% gives 33 rounded per line but 32 for the order), so the discount is rounded once
  and allocated by largest remainder; a unit test keeps that example.
- `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and type-aware ESLint caught an
  unsafe `any` from Zod's generic object shape and a redundant cast; both fixed without casts.

## Frontend builder — F1: app shell and API client

**Representative prompt.** "Replace the `apps/web` placeholder with Vite, React, TypeScript,
Tailwind, React Router and TanStack Query; mobile-first layout with placeholder routes; an API
client for `/api/v1` that adds `X-Customer-Email` from session state, creates an
`Idempotency-Key` for create, pay and refund, and maps `{ code, message }` error bodies to clear
messages. Do not invent endpoint types: they come from `@fena/shared` at gate B."

**What the AI did.**

- Checked current package versions in the registry (React Router 8, jest-dom 8, Tailwind 4) and
  read React Router 8's exports and changelog before relying on its API.
- Kept the idempotency key per customer action rather than per HTTP call: a double click or a
  retry after a network error must reuse the key, while a changed body (new `expectedTotal`
  after `PRICE_CHANGED`) needs a new one, or the API answers 409 for a reused key.
- Added a UUID fallback for `crypto.randomUUID`, which only exists in secure contexts, so the dev
  server still works when opened from a phone over the LAN.
- Injected the API client, session store and query client through context, so tests render the
  real route table in a memory router with their own instances.
- Smoke-tested the Vite proxy against a stub server and ran the Dockerfile's build command.

**Corrections made during the step.**

- The first lint run failed on React Fast Refresh (hooks exported from provider files) and on
  unbound store methods passed to `useSyncExternalStore`: contexts and hooks moved to `.ts`
  files, and the store methods became arrow-function properties.
- Root typecheck failed for the api and worker after filtered `pnpm add` calls in a fresh
  worktree; a full `pnpm install` linked the workspace packages again (an environment issue, not
  a code one).

## DevOps architect — D4 and D5: test environment and CI

**Representative prompt.** "Write `docker-compose.test.yml` per tab 5 and Node scripts behind
`pnpm test:integration` / `pnpm test:e2e` that start the profile or use already-running services,
wait for health, run and tear down. Then a GitHub Actions workflow on pushes to `dev`."

**What the AI did.**

- Resolved a tension in the plan (tab 5: tests share the dev Postgres; tab 6: test Postgres on
  tmpfs with its own ports) by supporting both: the Compose test profile has its own tmpfs
  Postgres and Redis pair, while `TEST_INFRA=external` runs against the dev containers or native
  services. Recorded in `docs/handoff.md`.
- Made `docker-compose.test.yml` include the base file, so it validates on its own and shares the
  simulator containers instead of duplicating them.
- Tested compose mode without Docker by putting a logging fake `docker` on `PATH`, which showed
  the script starts the right services and removes only the ones it started.
- Checked the latest major versions of the GitHub Actions used and validated the workflow with a
  schema validator.

**Corrections made during the step.**

- The first integration Vitest config merged its `include`/`exclude` into the unit config with
  `mergeConfig`, which concatenates arrays, so `*.int.test.ts` files were still excluded. Caught
  by a throwaway integration test; `vitest.shared.ts` now exports complete unit and integration
  configs.

## DevOps architect — D1 to D3: monorepo, infrastructure, app containers

**Setup.** One AI agent (Claude) acted as the DevOps architect, working from the implementation
plan (tabs 3 to 6 of the planning document). It was told what it owns (root config, `infra/`,
Dockerfiles, Compose files, `.github/`, `scripts/`), the target machine (Windows with Docker
Desktop) and that its own workspace had no Docker daemon.

**Representative prompt.** "Follow tab 6 section 4 exactly (D1 to D5). Every service address must
come from environment variables. The test scripts must also work against already-running external
services. Verify against native Postgres and two `redis-server` instances started from the same
config files the containers use."

**What the AI did.**

- Chose the monorepo mechanics: ESM with NodeNext, a custom `@fena/source` export condition so
  tests, dev and typecheck run from sources without a build, `pnpm deploy --legacy` for slim
  production images.
- Checked current package versions in the registry instead of relying on memory, and pinned
  TypeScript to 5.9 because the latest major (7) is not yet supported by typescript-eslint.
- Because Docker could not run in its workspace, validated Compose files with
  `docker compose config`, simulated the Dockerfile steps (`pnpm fetch`, offline install, build,
  `pnpm deploy`) on a clean copy, and exercised the Postgres init SQL and Redis configs on native
  services through `scripts/native-infra.mjs`.
- Made the Postgres health check use TCP (`pg_isready -h 127.0.0.1`): the temporary server used
  while init scripts run listens only on the socket, so a socket check would pass too early.

**Corrections made during the step.**

- `pnpm dev` initially started the simulators on the host as well, clashing with their containers
  on ports 4001/4002; split into `pnpm dev` (api, worker, web) and `pnpm dev:sims`.
- Vite reads `.env` from its own folder by default; set `envDir` to the repository root so one
  `.env` serves every app.
