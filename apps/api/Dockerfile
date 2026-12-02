FROM node:24-bookworm-slim AS packages
WORKDIR /app
RUN npm install --global pnpm@10.34.5
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/admin/package.json apps/admin/

FROM packages AS build
RUN pnpm --filter @skill-platform/api install --frozen-lockfile --prod=false
COPY apps/api apps/api/
RUN pnpm --filter @skill-platform/api build && pnpm --filter @skill-platform/api db:build-migrate

FROM packages AS production-deps
RUN pnpm --filter @skill-platform/api install --frozen-lockfile --prod

FROM node:24-bookworm-slim AS runtime
ARG GIT_COMMIT
RUN test -n "$GIT_COMMIT"
LABEL org.opencontainers.image.revision=$GIT_COMMIT
WORKDIR /app/apps/api
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_MIGRATIONS_DIR=/app/db/migrations
COPY --from=production-deps /app/node_modules /app/node_modules
COPY --from=production-deps /app/apps/api/node_modules ./node_modules
COPY --from=production-deps /app/apps/api/package.json ./package.json
COPY --from=build /app/apps/api/dist ./dist
COPY db/migrations /app/db/migrations
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health/ready').then(r=>{if(!r.ok)process.exitCode=1},()=>{process.exitCode=1})"]
CMD ["node", "dist/main.js"]
