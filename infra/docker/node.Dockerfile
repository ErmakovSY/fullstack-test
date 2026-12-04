# syntax=docker/dockerfile:1.7
#
# One multi-stage image for every Node service. The APP build argument selects the
# workspace package: api, worker, payment-sim or email-sim.
#
#   docker build -f infra/docker/node.Dockerfile --build-arg APP=api -t fena-api .
#
# Contract with the apps: `pnpm --filter @fena/<APP> build` writes dist/, and the
# service starts with `node dist/index.js` (api also ships dist/migrate.js, dist/seed.js).

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable
WORKDIR /repo

# Fetch every dependency from the lockfile only, so this layer stays cached until
# the lockfile changes.
FROM base AS deps
# Toolchain for native modules (for example better-sqlite3) when no prebuilt binary exists.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    corepack install && pnpm fetch

FROM deps AS build
ARG APP
RUN test -n "$APP" || (echo "build argument APP is required (api, worker, payment-sim, email-sim)" && exit 1)
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile
# Build the app and the workspace packages it depends on, then produce a standalone
# production bundle (dist + production node_modules, workspace packages copied in).
RUN pnpm --filter "@fena/${APP}..." run build \
 && pnpm --filter "@fena/${APP}" deploy --prod --legacy /out

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ARG APP
ENV NODE_ENV=production \
    APP_NAME=${APP}
WORKDIR /app
# /data holds simulator state (SQLite and similar); owned by the unprivileged user so a
# named volume mounted there is writable.
RUN mkdir -p /data && chown node:node /data
COPY --from=build --chown=node:node /out ./
USER node
STOPSIGNAL SIGTERM
CMD ["node", "dist/index.js"]
