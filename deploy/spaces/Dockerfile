FROM node:24-bookworm AS build
WORKDIR /workspace
COPY . .
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

ARG MEDPLUM_BASE_URL
ARG MEDPLUM_GIT_SHORTHASH
ENV MEDPLUM_BASE_URL=$MEDPLUM_BASE_URL \
    MEDPLUM_GIT_SHORTHASH=$MEDPLUM_GIT_SHORTHASH \
    MEDPLUM_REGISTER_ENABLED=false \
    NODE_OPTIONS=--max-old-space-size=4096
RUN ./node_modules/.bin/turbo run build --filter=@medplum/server --filter=@medplum/app --filter=medplum-provider --concurrency=2

FROM build AS server-dependencies
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund --prefer-offline

FROM node:24-bookworm-slim AS server
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=server-dependencies /workspace/package.json ./package.json
COPY --from=server-dependencies /workspace/node_modules ./node_modules
COPY --from=server-dependencies /workspace/packages/bot-layer ./packages/bot-layer
COPY --from=server-dependencies /workspace/packages/ccda ./packages/ccda
COPY --from=server-dependencies /workspace/packages/core ./packages/core
COPY --from=server-dependencies /workspace/packages/definitions ./packages/definitions
COPY --from=server-dependencies /workspace/packages/fhir-router ./packages/fhir-router
COPY --from=server-dependencies /workspace/packages/fhirtypes ./packages/fhirtypes
COPY --from=server-dependencies /workspace/packages/server ./packages/server
EXPOSE 8103
ENTRYPOINT ["node", "--experimental-loader=@opentelemetry/instrumentation/hook.mjs", "--import", "./packages/server/dist/otel/instrumentation.js", "./packages/server/dist/index.js"]

FROM caddy:2-alpine AS proxy
COPY deploy/spaces/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /workspace/packages/app/dist /srv/admin
COPY --from=build /workspace/examples/medplum-provider/dist /srv/provider
