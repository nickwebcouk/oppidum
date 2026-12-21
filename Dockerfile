# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
# Copy only what the web build needs so server-only changes reuse this stage.
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web
RUN npm run build --workspace @oppidum/web

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund
COPY packages/shared ./packages/shared
COPY apps/server ./apps/server
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY LICENSE THIRD_PARTY_NOTICES.md ./
# Keep commit/version metadata after the expensive layers so changing commit
# args does not invalidate npm ci or source/build layers.
ARG OPPIDUM_COMMIT=dev
ARG OPPIDUM_BRANCH=main
ARG OPPIDUM_BUILT_AT=
ENV OPPIDUM_COMMIT=$OPPIDUM_COMMIT OPPIDUM_BRANCH=$OPPIDUM_BRANCH OPPIDUM_BUILT_AT=$OPPIDUM_BUILT_AT
LABEL org.opencontainers.image.title="Oppidum" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.revision=$OPPIDUM_COMMIT \
      org.opencontainers.image.created=$OPPIDUM_BUILT_AT \
      org.opencontainers.image.version=$OPPIDUM_COMMIT
ENV PORT=6774 HOST=0.0.0.0 OPPIDUM_DATA_DIR=/data
EXPOSE 6774
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||6774)+'/api/version').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "apps/server/src/index.ts"]
