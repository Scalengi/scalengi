# Scalengi identity service. Build context: repository root.
FROM --platform=$BUILDPLATFORM rust:1.99.1-bookworm@sha256:e6f2cff35d0f309acf8433b4f05878ed77092602c5065cc81801177da0bb3a9c AS build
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
COPY services/identity-api/Cargo.toml services/identity-api/Cargo.lock ./services/identity-api/
COPY services/identity-api/rust ./services/identity-api/rust
COPY services/identity-api/migrations ./services/identity-api/migrations
RUN target=$(cat /rust-target) && \
    cargo auditable build --locked --release --manifest-path services/identity-api/Cargo.toml --target "$target" && \
    cp "services/identity-api/target/$target/release/scalengi-identity-api" /scalengi-identity-api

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
COPY --from=build /scalengi-identity-api /usr/local/bin/scalengi-identity-api
COPY LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/doc/scalengi/
# Bind and allowed origins are explicit deployment settings; secure cookies default to true.
USER 10001:10001
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["scalengi-identity-api", "--healthcheck"]
CMD ["scalengi-identity-api"]
