# Scalengi identity service. Build context: repository root.
FROM rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94 AS build
# cargo-auditable records the crate list in the binary, so image scanners and SBOMs see it.
RUN cargo install cargo-auditable --version 0.7.8 --locked
WORKDIR /workspace
COPY services/identity-api/Cargo.toml services/identity-api/Cargo.lock ./services/identity-api/
COPY services/identity-api/rust ./services/identity-api/rust
COPY services/identity-api/migrations ./services/identity-api/migrations
RUN cargo auditable build --locked --release --manifest-path services/identity-api/Cargo.toml

# Distroless (Debian 13; binaries built against the older glibc of bookworm run on it): glibc, libgcc, CA certificates and tzdata only; no shell, no package manager.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:46bae1955087b0be4992274c775bbc94896c664fad4a45c0ab0cbbb6d4cf47ea
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Scalengi identity" \
      org.opencontainers.image.description="Scalengi accounts, sessions and single sign-on" \
      org.opencontainers.image.source="https://github.com/Scalengi/scalengi" \
      org.opencontainers.image.licenses="BUSL-1.1" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
COPY --from=build /workspace/services/identity-api/target/release/scalengi-identity-api /usr/local/bin/scalengi-identity-api
COPY LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/doc/scalengi/
# Bind and allowed origins are explicit deployment settings; secure cookies default to true.
USER 10001:10001
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["scalengi-identity-api", "--healthcheck"]
CMD ["scalengi-identity-api"]
