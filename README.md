# Fena Orders module

Full-stack assessment: an Orders module (API, worker, React web app) with simulated payment and
email providers, built as a pnpm monorepo and run with Docker Compose.

| Path               | What it is                                                             |
| ------------------ | ---------------------------------------------------------------------- |
| `apps/api`         | Fastify Orders API                                                     |
| `apps/worker`      | Background worker (outbox relay, expiry, email, refunds, reconciler)   |
| `apps/web`         | React web app (Vite)                                                   |
| `apps/payment-sim` | Simulated payment provider (hosted checkout, signed webhooks, refunds) |
| `apps/email-sim`   | Simulated transactional email vendor with a web inbox                  |
| `packages/domain`  | Pure business logic: pricing, VAT, coupons, state machine              |
| `packages/shared`  | Zod schemas and API types shared by the API and the web app            |
| `infra/`           | Postgres init, Redis configs, Dockerfiles, migrations and seed data    |
| `scripts/`         | Node helper scripts (test orchestration, no-Docker mode)               |
| `docs/`            | Hand-over notes, AI usage, architecture and decisions                  |

## Setup

### Prerequisites

- **Node.js 22** (see `.nvmrc`) and **pnpm 10** through Corepack: `corepack enable`
  (the `packageManager` field pins the exact pnpm version).
- **Docker Desktop** (Windows/macOS) or Docker Engine with Compose v2 (Linux).
- Git. The repository forces LF line endings through `.gitattributes`, so no extra Git setting
  is needed on Windows.

### First run

```bash
git clone https://github.com/ErmakovSY/fullstack-test.git
cd fullstack-test
corepack enable
pnpm install
cp .env.example .env          # Windows cmd: copy .env.example .env
pnpm infra:up                 # Postgres, redis-cache, redis-queue, payment-sim, email-sim (waits until healthy)
pnpm db:migrate
pnpm db:seed
pnpm dev                      # api :3000, worker :3001, web :5173 on the host
```

Open http://localhost:5173. The email inbox is at http://localhost:4002.

During development the apps run on the host (bind-mounted source in Docker is slow on Windows);
only the infrastructure and the two simulators run in Docker. Simulators deliver webhooks to the
API through `host.docker.internal`.

### Ports

| Service                   | Port |
| ------------------------- | ---- |
| web                       | 5173 |
| api                       | 3000 |
| worker (health only)      | 3001 |
| payment-sim               | 4001 |
| email-sim (API and inbox) | 4002 |
| postgres                  | 5432 |
| redis-cache               | 6379 |
| redis-queue               | 6380 |
| postgres (test profile)   | 5433 |
| redis-cache (test)        | 6381 |
| redis-queue (test)        | 6382 |

Every port and address is an environment variable; see `.env.example`.

### Commands

| Command                 | What it does                                                                 |
| ----------------------- | ---------------------------------------------------------------------------- |
| `pnpm dev`              | Run api, worker and web on the host with reload                              |
| `pnpm build`            | Build every package                                                          |
| `pnpm lint`             | ESLint and Prettier check                                                    |
| `pnpm typecheck`        | TypeScript in every package                                                  |
| `pnpm test`             | Unit tests, no infrastructure needed                                         |
| `pnpm test:integration` | Start the Compose test profile, run integration tests, tear down             |
| `pnpm test:e2e`         | Start the full stack in containers and run the Playwright scenario           |
| `pnpm db:migrate`       | Apply database migrations to `DATABASE_URL`                                  |
| `pnpm db:seed`          | Idempotent import of the provided data and fixtures                          |
| `pnpm infra:up`         | Start infrastructure and simulators in Docker and wait until healthy         |
| `pnpm infra:down`       | Stop them (data volumes are kept; add `-v` to `docker compose down` to wipe) |
| `pnpm stack:up`         | Build and start the full stack in containers (`--profile app`)               |
| `pnpm stack:down`       | Stop the full stack                                                          |

### Full stack in containers

```bash
pnpm stack:up     # docker compose --profile app up -d --build --wait
```

This builds the images (one multi-stage Dockerfile for the Node apps, one for the web app), runs
migrations and seed in the one-shot `migrate` service, then starts api, worker and web.

### Testing

- `pnpm test` runs unit tests only and needs no infrastructure.
- `pnpm test:integration` starts the Compose test profile (`docker-compose.test.yml`: Postgres
  on tmpfs at 5433, Redis at 6381/6382, plus the shared simulators), waits until healthy, runs the
  integration, provider and worker tests, and removes the containers it started. With services
  already running, use `TEST_INFRA=external` (PowerShell: `$env:TEST_INFRA="external"`).
- `pnpm test:e2e` builds and starts the full stack and runs the Playwright scenario.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, build and integration tests on
every push to `dev`; the end-to-end job runs once the repository variable `RUN_E2E` is `true`.

### Running without Docker (Linux only)

On a Linux machine with native PostgreSQL 16 and `redis-server` 7 installed (for example a cloud
workspace or CI without Docker), `pnpm infra:native` starts the same infrastructure from the same
files the containers use. See `docs/handoff.md` (Gate A) for details and the matching
`TEST_INFRA=external` test mode.
