# Scalengi Core: API and web interface in one image. Build context: repository root.
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS web
WORKDIR /workspace
RUN npm install --global pnpm@10.32.1 && chown node:node /workspace
COPY --chown=node:node . .
USER node
RUN pnpm install --frozen-lockfile && pnpm --filter @scalengi/contracts build && pnpm --filter @scalengi/web build

FROM --platform=$BUILDPLATFORM rust:1.100.1-bookworm@sha256:e8e9a26557403bec5a37ba8b0c3f57ec0992f984ade7dee820071ab418a86b85 AS api
# cargo-auditable records the crate list in the binary, so image scanners and SBOMs see it.
RUN cargo install cargo-auditable --version 0.7.8 --locked
ARG TARGETARCH
# Built on the runner's own architecture and cross-compiled for the image's: no emulation.
# The Debian cross compilers stand in for the C parts (ring, aws-lc) of the target.
ENV CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc \
    AR_x86_64_unknown_linux_gnu=x86_64-linux-gnu-ar \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
    AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) target=x86_64-unknown-linux-gnu; gnu=x86-64-linux-gnu ;; \
      arm64) target=aarch64-unknown-linux-gnu; gnu=aarch64-linux-gnu ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    if [ "$(uname -m)" != "${target%%-*}" ]; then \
      apt-get update; \
      apt-get install -y --no-install-recommends "gcc-$gnu" "libc6-dev-$TARGETARCH-cross"; \
      rm -rf /var/lib/apt/lists/*; \
    fi; \
    rustup target add "$target"; \
    echo "$target" > /rust-target
WORKDIR /workspace
# One Cargo workspace (backlog #18): its manifest, its lockfile and every member manifest.
COPY Cargo.toml Cargo.lock ./
COPY services/core-api/Cargo.toml ./services/core-api/
COPY services/identity-api/Cargo.toml ./services/identity-api/
COPY services/core-api/rust ./services/core-api/rust
COPY services/core-api/protocol ./services/core-api/protocol
COPY config/metamodels ./config/metamodels
COPY config/demo ./config/demo
COPY db/manifest.json ./db/manifest.json
COPY db/migrations ./db/migrations
COPY docs/contracts/core-openapi.json ./docs/contracts/core-openapi.json
RUN target=$(cat /rust-target) && \
    cargo auditable build --locked --release -p scalengi-core-api --target "$target" && \
    cp "target/$target/release/scalengi-core-api" /scalengi-core-api

# Distroless (Debian 13; binaries built against the older glibc of bookworm run on it): glibc, libgcc, CA certificates and tzdata only; no shell, no package manager.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runtime
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Scalengi Core" \
      org.opencontainers.image.description="Scalengi API and web interface" \
      org.opencontainers.image.source="https://github.com/Scalengi/scalengi" \
      org.opencontainers.image.licenses="BUSL-1.1" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
WORKDIR /app
COPY --from=api /scalengi-core-api /usr/local/bin/scalengi-core-api
# Served files belong to root: the runtime user reads them and cannot change them.
COPY --from=web /workspace/apps/web/dist/ ./web/
COPY LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/doc/scalengi/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 WEB_ROOT=/app/web
USER 10001:10001
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["scalengi-core-api", "--healthcheck"]
CMD ["scalengi-core-api"]
