# Scalengi Core: API and web interface in one image. Build context: repository root.
FROM node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS web
WORKDIR /workspace
RUN npm install --global pnpm@10.32.1 && chown node:node /workspace
COPY --chown=node:node . .
USER node
RUN pnpm install --frozen-lockfile && pnpm --filter @scalengi/contracts build && pnpm --filter @scalengi/web build

FROM rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94 AS api
# cargo-auditable records the crate list in the binary, so image scanners and SBOMs see it.
RUN cargo install cargo-auditable --version 0.7.8 --locked
WORKDIR /workspace
COPY services/core-api/Cargo.toml services/core-api/Cargo.lock ./services/core-api/
COPY services/core-api/rust ./services/core-api/rust
COPY services/core-api/protocol ./services/core-api/protocol
COPY config/metamodels ./config/metamodels
COPY config/demo ./config/demo
COPY db/manifest.json ./db/manifest.json
COPY db/migrations ./db/migrations
COPY docs/contracts/core-openapi.json ./docs/contracts/core-openapi.json
RUN cargo auditable build --manifest-path services/core-api/Cargo.toml --locked --release

# Distroless (Debian 13; binaries built against the older glibc of bookworm run on it): glibc, libgcc, CA certificates and tzdata only; no shell, no package manager.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:46bae1955087b0be4992274c775bbc94896c664fad4a45c0ab0cbbb6d4cf47ea AS runtime
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Scalengi Core" \
      org.opencontainers.image.description="Scalengi API and web interface" \
      org.opencontainers.image.source="https://github.com/Scalengi/scalengi" \
      org.opencontainers.image.licenses="BUSL-1.1" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
WORKDIR /app
COPY --from=api /workspace/services/core-api/target/release/scalengi-core-api /usr/local/bin/scalengi-core-api
# Served files belong to root: the runtime user reads them and cannot change them.
COPY --from=web /workspace/apps/web/dist/ ./web/
COPY LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/doc/scalengi/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 WEB_ROOT=/app/web
USER 10001:10001
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["scalengi-core-api", "--healthcheck"]
CMD ["scalengi-core-api"]
