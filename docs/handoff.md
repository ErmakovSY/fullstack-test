# Hand-over notes

Gate hand-overs, contract changes and requests between agents (DevOps, Backend, Frontend).
Newest entries first. A change in another agent's area is requested here; the owner makes it.

---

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
