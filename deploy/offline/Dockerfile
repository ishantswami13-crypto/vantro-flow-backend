# Halvor for one Linux machine with no internet: app, API and database in one
# image. Build it where there is internet (./build.sh), carry the file across.
# See README.md in this folder.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG POSTGRES_IMAGE=postgres:17-bookworm

# ── API ──
FROM ${NODE_IMAGE} AS api
WORKDIR /app/backend
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN npm sbom --omit dev --sbom-format cyclonedx > parts.json
COPY server.js supabase-schema.sql supabase-phase2c32-schema.sql supabase-error-events-rollout.sql ./
COPY migrations ./migrations
COPY scripts/migrate.js scripts/two-step-off.js ./scripts/
COPY lib ./lib
# Email is not part of this build. What sent it is deleted, not switched off;
# credentials.js, store.js and normalize.js stay because other parts read them.
RUN rm -r lib/routes/outreach.js lib/email lib/connectors/gmailInbox.js \
 && find lib/domain/outbound -type f ! -name credentials.js ! -name store.js ! -name normalize.js -delete \
 && find lib -name '*.test.*' -delete
COPY deploy/offline/stubs/lib ./lib

# ── App ──
FROM ${NODE_IMAGE} AS web
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_HALVOR_OFFLINE=true NEXT_PUBLIC_API_URL=/backend
COPY --from=frontend package.json package-lock.json ./
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm ci --no-audit --no-fund
COPY --from=frontend . .
# No network from here on: a build that needs the internet fails here, not at the customer.
RUN --network=none npm run build
# The public site is not in this build, so neither are its films and its one-page check.
RUN rm -rf public/film public/rbi-model-risk-check.html && cp -r public .next/standalone/public && cp -r .next/static .next/standalone/.next/static \
 && npm sbom --omit dev --sbom-format cyclonedx > .next/standalone/parts.json

# ── The image that ships ──
FROM ${POSTGRES_IMAGE}
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="Halvor (offline)" org.opencontainers.image.vendor="Fortheon" org.opencontainers.image.revision=${GIT_SHA}
COPY --from=api /usr/local/bin/node /usr/local/bin/node
COPY --from=api /app/backend /app/backend
COPY --from=web /src/.next/standalone /app/frontend
COPY deploy/offline/bin/halvor.js /app/bin/halvor.js
RUN chmod 755 /app/bin/halvor.js && ln -s /app/bin/halvor.js /usr/local/bin/halvor \
 && install -d -o postgres -g postgres -m 700 /data /run/halvor
USER postgres
# Replaces the base image's volume, entrypoint and port.
VOLUME ["/data"]
ENTRYPOINT ["halvor"]
CMD ["start"]
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=10s --start-period=120s --retries=4 CMD ["halvor", "health"]
