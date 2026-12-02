# syntax=docker/dockerfile:1
#
# The factory's own image: the API, the worker and the CLI, built from this
# repository. One image, three entrypoints, so every process in a deployment
# runs exactly the same build.
#
# This is not the T2 toolchain image in the repository root's Dockerfile.
# That one is what the factory runs *target repositories'* commands in; this
# one is the factory itself.
#
#   docker build -f deploy/Dockerfile -t factory .
#
# The base image is pinned by tag here and by digest through Renovate
# (renovate.json, "pinDigests" for docker): a moving base makes a build that
# cannot be reproduced. Pass --build-arg NODE_IMAGE=node:22-alpine@sha256:…
# to pin it by hand.

ARG NODE_IMAGE=node:22-alpine

# --- build: install everything, compile, then drop the dev dependencies ----
FROM ${NODE_IMAGE} AS build
RUN corepack enable && corepack prepare pnpm@10.8.1 --activate
WORKDIR /src

# The lockfile and manifests first, so the dependency layer is cached until
# a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/artefacts/package.json packages/artefacts/
COPY packages/broker/package.json packages/broker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/definition/package.json packages/definition/
COPY packages/domain/package.json packages/domain/
COPY packages/gateway/package.json packages/gateway/
COPY packages/orchestrator/package.json packages/orchestrator/
COPY packages/sandbox/package.json packages/sandbox/
COPY packages/store/package.json packages/store/
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tsconfig.base.json tsconfig.json ./
COPY packages packages
COPY apps apps
RUN pnpm exec tsc --build packages/contracts packages/domain packages/store packages/definition \
      packages/sandbox packages/gateway packages/broker packages/artefacts packages/orchestrator \
      apps/api apps/worker apps/cli

# Reinstall with production dependencies only: the runtime stage copies this
# node_modules tree, so nothing a test or a build needed ships.
RUN pnpm install --frozen-lockfile --prod --offline --ignore-scripts

# --- runtime ----------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
RUN apk add --no-cache tini \
 && addgroup -S factory && adduser -S -G factory -H -h /app factory
WORKDIR /app
ENV NODE_ENV=production \
    FACTORY_MIGRATIONS_DIR=/app/migrations

COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages packages
COPY --from=build /src/apps/api/package.json apps/api/
COPY --from=build /src/apps/api/dist apps/api/dist
COPY --from=build /src/apps/api/node_modules apps/api/node_modules
COPY --from=build /src/apps/worker/package.json apps/worker/
COPY --from=build /src/apps/worker/dist apps/worker/dist
COPY --from=build /src/apps/worker/node_modules apps/worker/node_modules
COPY --from=build /src/apps/cli/package.json apps/cli/
COPY --from=build /src/apps/cli/dist apps/cli/dist
COPY --from=build /src/apps/cli/node_modules apps/cli/node_modules
COPY migrations migrations

# Sources and build info are not needed at runtime; the packages' dist/ is.
RUN find packages -mindepth 2 -maxdepth 2 \( -name src -o -name '*.tsbuildinfo' -o -name tsconfig.json \) \
      -exec rm -rf {} + \
 && chown -R root:root /app && chmod -R a-w /app \
 && mkdir /config && chown factory:factory /config

# Non-root, and /app is read-only. /config is the one writable path: the CLI
# keeps its login there (a volume in compose).
USER factory

# tini forwards SIGTERM to node, so the processes' graceful shutdown runs.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/api/dist/main.js"]

ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/Shakilkhan24/SFT-FACTORY" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.title="factory" \
      org.opencontainers.image.description="The Software Factory: API, worker and CLI"
