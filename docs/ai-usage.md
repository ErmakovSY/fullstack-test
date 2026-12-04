# AI usage

How AI assistants were used to build this project: representative prompts, what was accepted,
and what was corrected. Each agent adds entries as it goes. Newest entries first.

---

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
