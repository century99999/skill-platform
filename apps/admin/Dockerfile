FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@10.34.5
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/admin/package.json apps/admin/
RUN pnpm --filter @skill-platform/admin install --frozen-lockfile --prod=false
COPY apps/admin apps/admin/
RUN pnpm --filter @skill-platform/admin build

FROM nginx:stable-alpine AS runtime
ARG GIT_COMMIT
RUN test -n "$GIT_COMMIT"
LABEL org.opencontainers.image.revision=$GIT_COMMIT
COPY --from=build /app/apps/admin/dist /usr/share/nginx/html
COPY apps/admin/nginx.conf /etc/nginx/nginx.conf
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/health/live"]
ENTRYPOINT ["nginx", "-g", "daemon off;"]
