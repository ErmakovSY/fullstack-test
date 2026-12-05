# Fena Orders module

The Orders module of an e-commerce system: customers build an order from the seeded catalogue
(GB or IE delivery, GBP or EUR, VAT, coupons), pay on a simulated hosted checkout, get a
confirmation email, and can request a full refund. Unpaid orders expire after 10 minutes, on
their own. Payments and email go through two simulated providers that behave like real vendors
(signed webhooks, retries, rate limits, failures on demand).

TypeScript everywhere: a Fastify API, a background worker (BullMQ), a React web app, PostgreSQL
and two Redis instances (cache and queue), in a pnpm monorepo run with Docker Compose.

| Path               | What it is                                                                     |
| ------------------ | ------------------------------------------------------------------------------ |
| `apps/api`         | Orders API (`/api/v1`), webhook intake, health and readiness                   |
| `apps/worker`      | Expiry and sweeper, outbox relay, email, refunds, reconciler                   |
| `apps/web`         | React web app (Vite, Tailwind, TanStack Query)                                 |
| `apps/payment-sim` | Simulated payment provider: intents, hosted checkout, signed webhooks, refunds |
| `apps/email-sim`   | Simulated email vendor with a web inbox                                        |
| `packages/domain`  | Pure business logic: pricing, VAT, coupons, state machine                      |
| `packages/shared`  | HTTP contract: Zod schemas, types, error codes, OpenAPI                        |
| `infra/`           | Migrations, seed data, Postgres init, Redis configs, Dockerfiles               |
| `e2e/`             | Playwright end-to-end tests                                                    |
| `docs/`            | Architecture, decisions, production readiness, AI usage                        |

## Prerequisites

- **Windows 10/11 with Docker Desktop** (WSL 2 backend), or macOS/Linux with Docker Engine and
  Compose v2.
- **Node.js 22** (`.nvmrc`) and **pnpm via Corepack**: run `corepack enable` once; the
  `packageManager` field pins pnpm 10.
- Git. Line endings are fixed to LF by `.gitattributes`, so no Git setting is needed on Windows.

Ports used: web 5173, api 3000, worker 3001 (health only), payment-sim 4001, email-sim 4002,
Postgres 5432, redis-cache 6379, redis-queue 6380 (and 5433, 6381, 6382 for the integration test
profile). All of them are set in `.env.example`.

## Setup and run

```powershell
git clone https://github.com/ErmakovSY/fullstack-test.git D:\projects\fullstack-test
cd D:\projects\fullstack-test
corepack enable
pnpm install
Copy-Item .env.example .env        # macOS/Linux: cp .env.example .env
```

### Option A: everything in Docker

```powershell
pnpm stack:up      # docker compose --profile app up -d --build --wait api worker web
```

This builds the images, starts Postgres, both Redis instances and the simulators, runs
migrations and the seed (provided data plus fixtures) in the one-shot `migrate` service, then
starts the api, worker and web containers. Open http://localhost:5173. Stop with
`pnpm stack:down` (data volumes are kept; `docker compose --profile app down -v` wipes them).

### Option B: development mode (infrastructure in Docker, apps on the host)

```powershell
pnpm infra:up      # Postgres, redis-cache, redis-queue, payment-sim, email-sim; waits until healthy
pnpm db:migrate
pnpm db:seed       # idempotent; loads the fixtures too outside production
pnpm dev           # api :3000, worker :3001, web :5173 with reload
```

The apps run on the host because bind-mounted source code in Docker is slow on Windows. The
simulators reach the API on the host through `host.docker.internal`. Stop the containers with
`pnpm infra:down`. Options A and B use the same ports, so run one at a time.

### Without Docker (Linux only)

With native PostgreSQL 16 and `redis-server` 7 installed (a cloud workspace, CI without Docker):

```bash
pnpm infra:native up    # same init SQL and Redis configs as the containers, same ports
pnpm db:migrate && pnpm db:seed
pnpm dev:sims           # payment-sim :4001, email-sim :4002 on the host
pnpm dev                # api, worker, web
```

`pnpm infra:native status` checks the services; `pnpm infra:native down` stops them.

## Demo walkthrough

1. Open http://localhost:5173 and enter a customer email. Emails match exactly, letter case
   included.

   | Email                          | Profile             | Useful for                                      |
   | ------------------------------ | ------------------- | ----------------------------------------------- |
   | `coupons@fixtures.test`        | GB, GBP             | every coupon rule (see below)                   |
   | `gb.basic@fixtures.test`       | GB, GBP, no coupons | the plain flow                                  |
   | `ie.eur@fixtures.test`         | IE, EUR             | EUR prices and 23% VAT                          |
   | `gb.to.ie@fixtures.test`       | GB, GBP             | delivering to Ireland (VAT follows the country) |
   | `olivia.bennett@example.co.uk` | GB, GBP, 3 coupons  | the provided-data stand-ins (`SOFA15`, ...)     |

   Coupons of `coupons@fixtures.test`: `PLAIN10` (10% on everything), `FURN15` (furniture
   only), `ELEC20` (electronics only), `OLD30` (expired), `MIN50` (minimum spend 50.00),
   `CAP50` (50% capped at 10.00), `MULTI2` (two uses), `FUTURE` (not valid yet), `FREE100`
   (zero total, confirmed without payment), `BAD150` (invalid percentage, always rejected).
   Useful fixture products: "Fixture Last one" (1 in stock), "Fixture Backorder" (sells when
   out of stock), "Fixture Out of stock", "Fixture GBP only" / "EUR only", "Fixture Zero-rated
   book" (0% VAT).

2. Add products, open the review, switch the delivery country and pick a coupon: the preview
   shows lines, discount, VAT and the total you will be charged. Place the order: stock and the
   coupon are reserved and a 10-minute countdown starts.
3. **Pay.** The hosted checkout on payment-sim (http://localhost:4001) lists the test cards:

   | Card                  | Result                                     |
   | --------------------- | ------------------------------------------ |
   | `4242 4242 4242 4242` | succeeds                                   |
   | `4000 0000 0000 0002` | declined (`card_declined`)                 |
   | `4000 0000 0000 9995` | declined (`insufficient_funds`)            |
   | `4000 0000 0000 3220` | 3-D Secure step (approve or fail it)       |
   | `4000 0000 0000 0077` | slow processing (about 8 s), then succeeds |

   The order buttons also offer "success" and "declined" shortcuts. A declined payment keeps the
   order payable; the order becomes paid only when payment-sim's signed webhook arrives (the page
   polls until it does).

4. **Email.** The confirmation email appears in the email-sim inbox: http://localhost:4002/inbox.
5. **Refund.** On a paid order, request a refund: the order shows "refund pending", then
   "refunded"; stock is restocked and the coupon released. To see a failed refund first:
   `curl.exe -X POST http://localhost:4001/_sim/faults -H "Authorization: Bearer sk_test_fena_dev" -H "Content-Type: application/json" -d "{\"failNextRefunds\":1}"`.
6. **Expiry.** Leave an order unpaid: after 10 minutes the worker expires it (cancelled /
   expired), releases the stock and the coupon and counts an abandoned order. To watch it sooner,
   set `ORDER_EXPIRY_MS=60000` (and optionally `SWEEPER_INTERVAL_MS=5000`) in `.env`, then
   restart `pnpm dev` (Option B) or run `pnpm stack:up` again (Option A).

## Tests

| Command                 | What runs                                                                                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`             | Unit and component tests (domain, contract, simulators, web). No infrastructure.                                                                                                                                       |
| `pnpm test:integration` | Integration, provider and worker tests against real Postgres, Redis and the simulators. Starts the Compose test profile (Postgres on tmpfs :5433, Redis :6381/:6382, shared simulators), then removes what it started. |
| `pnpm test:e2e`         | Playwright: the order lifecycle (coupon, delivery to IE, declined then paid, email, refund) and a responsive check at 375/768/1280 px, on the full Docker stack.                                                       |

On Windows, run them from PowerShell with Docker Desktop running. Before the first e2e run,
install the browser once: `pnpm --filter @fena/e2e exec playwright install chromium`.

To run against services that are already up (Option B, or no Docker) instead of starting
containers:

```powershell
$env:TEST_INFRA = "external"           # bash: TEST_INFRA=external pnpm test:integration
pnpm test:integration                  # needs the simulators running (pnpm infra:up or pnpm dev:sims)
pnpm test:e2e                          # needs the whole stack running (Option B: pnpm dev)
Remove-Item Env:TEST_INFRA
```

`KEEP_TEST_INFRA=1` leaves the test containers running for inspection. The Playwright report:
`pnpm --filter @fena/e2e report`. Other checks: `pnpm lint`, `pnpm typecheck`, `pnpm build`.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, build and the integration tests
on every push to `dev` and `main`; the e2e job runs when the repository variable `RUN_E2E` is
`true`.

## Seed data

`pnpm db:seed` (and the `migrate` container) runs an idempotent upsert from `infra/seed/`:

- `data/customers.json` and `data/products.json`: **stand-ins** for the provided customer and
  product data, written by hand in the brief's exact shape because no files came with the brief.
  Replace them with the real files unchanged (same names and shape); nothing else changes.
- `vat-rates.json`: GB 20%, IE 23% (changeable at runtime through the internal VAT endpoint).
- `fixtures.json`: the edge-case customers, coupons and products above. Loaded outside
  production, or when `SEED_FIXTURES=1` (the default for the Compose `migrate` service).

Rules for re-runs and the coupon import: `infra/seed/README.md`.

## Documentation

- [Architecture](docs/architecture.md): production architecture diagram, components, data flows,
  what is implemented, simulated or still needed.
- [Decisions and assumptions](docs/decisions.md): technical decisions, business rules and
  assumptions, known limitations.
- [Production readiness](docs/production-readiness.md): what a real deployment needs.
- [AI-assisted development](docs/ai-usage.md): how AI was used, with examples.
- [Hand-over log](docs/handoff.md): the agents' notes per step, API contract and run notes.
- `e2e/README.md`, `infra/seed/README.md`: details for the end-to-end tests and the seed.

## Troubleshooting

- **A port is in use:** another stack is running (for example Option A and Option B together).
  Stop one, or change the port in `.env`.
- **Payments stay pending in Option B:** payment-sim must reach the API on the host through
  `host.docker.internal:3000`; make sure `pnpm dev` is running and Windows Firewall allows Node.
- **`pnpm install` refuses the Node version:** use Node 22 (`nvm use` or `fnm use` reads
  `.nvmrc`).
