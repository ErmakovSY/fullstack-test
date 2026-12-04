# End-to-end tests (Playwright)

Two specs run against the full stack (web, api, worker, payment-sim, email-sim, Postgres, Redis):

- `tests/order-lifecycle.spec.ts` (tab 5, section 4): a GB customer orders to Ireland with a
  coupon → the payment is declined on payment-sim's hosted checkout → retried and paid → the
  confirmation email is in the email-sim inbox → a refund is requested → the order is refunded.
- `tests/responsive.spec.ts`: start, products, cart, order and orders screens at 375, 768 and
  1280 px; fails on sideways scrolling or the wrong navigation for the width, and attaches
  full-page screenshots to the report.

They use the seed fixtures (`coupons@fixtures.test`, `gb.basic@fixtures.test`), so the database
must be seeded with `SEED_FIXTURES=1` (the default in Compose and outside production).

## Windows with Docker Desktop

```powershell
pnpm install
Copy-Item .env.example .env                       # once
pnpm --filter @fena/e2e exec playwright install chromium   # once
pnpm test:e2e
```

`pnpm test:e2e` builds and starts the Compose `app` profile (migrate + seed with fixtures, api,
worker, web, simulators), waits for health, runs the tests, then removes the containers it started
(data volumes are kept). `$env:KEEP_TEST_INFRA=1` keeps the stack running afterwards. The HTML
report: `pnpm --filter @fena/e2e report` (traces and screenshots of failures are in it).

## Against a stack that is already running (no Docker, or a stack started by hand)

```bash
pnpm infra:native up                 # or: pnpm infra:up (Docker)
pnpm db:migrate && pnpm db:seed
pnpm dev:sims                        # skip if the simulators run in Docker
pnpm dev                             # api, worker, web
TEST_INFRA=external pnpm test:e2e
```

`E2E_BASE_URL`, `E2E_API_URL`, `E2E_PAYMENT_SIM_URL` and `E2E_EMAIL_SIM_URL` override the default
`localhost` ports; `E2E_BROWSER_CHANNEL=chrome` uses an installed Google Chrome instead of
Playwright's Chromium.

The scenario reuses coupons: single-use ones come back when its refund completes. If a run is
interrupted after the order is placed, the next run picks another of the fixture coupons; the
reserved one returns when that order expires (10 minutes).
