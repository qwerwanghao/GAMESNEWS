# One image for every role: setup (migrations and seed), api, worker and web.
# Build arg NPM_REGISTRY switches the npm registry (e.g. https://registry.npmmirror.com in mainland China).
FROM node:24-trixie-slim AS base
WORKDIR /app
# pg_dump for the optional database backups (Debian's client matches the PostgreSQL 17 server in compose).
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client ca-certificates \
 && rm -rf /var/lib/apt/lists/*

FROM base AS build
ARG NPM_REGISTRY=
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/backend/package.json packages/backend/
COPY packages/contracts/package.json packages/contracts/
COPY industry/package.json industry/
COPY site/package.json site/
COPY modules/game-discovery/package.json modules/game-discovery/
RUN npm ci --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY}
COPY . .
RUN npm run build -w @aihot/web

FROM build AS prune
RUN npm prune --omit=dev --no-audit --no-fund

FROM base
ENV NODE_ENV=production
COPY --from=prune --chown=node:node /app /app
# The scheduled backup invokes pg_dump with the worker connection. Where the operator supplies
# a backup connection, replace that argument before exec, keeping credentials out of argv.
COPY --chmod=755 <<'PG_DUMP' /usr/local/bin/pg_dump
#!/usr/local/bin/node
const args = process.argv.slice(2);
const env = { ...process.env };
if (env.BACKUP_DATABASE_URL && /^postgres(?:ql)?:\/\//.test(args.at(-1) ?? "")) {
  const url = new URL(env.BACKUP_DATABASE_URL);
  const credentials = [...url.searchParams].filter(([key]) => key === "user" || key === "password");
  for (const [envName, key, value] of [["PGUSER", "user", url.username], ["PGPASSWORD", "password", url.password]]) {
    delete env[envName];
    if (value) env[envName] = decodeURIComponent(value);
    for (const [option, setting] of credentials) if (option === key) env[envName] = setting;
  }
  url.username = url.password = "";
  url.search = url.search.slice(1).split("&").filter((option) => {
    const key = decodeURIComponent(option.split("=", 1)[0]);
    return key !== "user" && key !== "password";
  }).join("&");
  args[args.length - 1] = url.href;
}
const pgDump = "/usr/bin/pg_dump";
process.execve(pgDump, [pgDump, ...args], env);
PG_DUMP
RUN mkdir -p /data && chown node:node /data
ARG AIHOT_RELEASE=dev
ENV AIHOT_RELEASE=$AIHOT_RELEASE
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.ts"]
