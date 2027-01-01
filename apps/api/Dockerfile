# Build from the repository root: docker build -f apps/api/Dockerfile .
FROM node:26-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@12.16.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/website/package.json ./apps/website/package.json
COPY apps/connector/package.json ./apps/connector/package.json
COPY apps/protocol ./apps/protocol

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY apps/api/tsconfig.json ./apps/api/tsconfig.json
COPY apps/api/src ./apps/api/src
RUN pnpm --filter @kloud/api run build

FROM base AS production-dependencies
RUN pnpm --filter @kloud/api... install --prod --frozen-lockfile

FROM node:26-bookworm-slim AS runtime
# Git and SSH read repositories that were added by address or key.
# The PostgreSQL tools back up Kloud itself. They have to be at least as new as
# the database, so they come from PostgreSQL and not from Debian.
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client ca-certificates postgresql-common \
  && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
  && apt-get install -y --no-install-recommends postgresql-client-17 && rm -rf /var/lib/apt/lists/*
RUN install -d -o node -g node -m 700 /var/lib/kloud-backups /var/lib/kloud-requests
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=production-dependencies --chown=node:node /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=production-dependencies --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=production-dependencies --chown=node:node /app/apps/protocol ./apps/protocol
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
# The updater takes its script and the next Compose file from this image.
COPY scripts/kloud-update.sh ./scripts/kloud-update.sh
COPY compose.dashboard.yaml ./compose.dashboard.yaml
# For servers that are added over SSH.
COPY compose.connector.yaml ./compose.connector.yaml
ARG KLOUD_VERSION=
ARG KLOUD_REVISION=
ENV KLOUD_BUILD_VERSION=$KLOUD_VERSION
ENV KLOUD_BUILD_REVISION=$KLOUD_REVISION
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/api/dist/index.js"]
