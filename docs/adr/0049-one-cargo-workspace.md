# ADR 0049 — One Cargo workspace for the Rust services

18 December 2026 — accepted, backlog #18.

## Context

The Core and the identity service were two separate Cargo projects. Each had its own lockfile, its own `target/` folder and its own toolchain file. Their shared dependencies could drift apart (uuid 1.28 in the Core, 1.29 in the identity service), a security fix had to be resolved twice, and a fresh checkout compiled the shared crates twice. The identity service also stayed on the 2021 edition.

## Decision

- A root `Cargo.toml` declares a workspace with the two services as members. There is one `Cargo.lock`, one `target/` folder and one `rust-toolchain.toml`, all at the root.
- The lint rules (no unsafe code, no `unwrap` or `expect` outside tests) and the release profile are declared once in the workspace; each service inherits them.
- The identity service moves to the 2024 edition. Shared dependencies resolve to one version.
- The services stay separate packages, with their own binaries, images and versions in step with `VERSION`.
- Each Dockerfile copies the workspace manifest, the lockfile and the two member manifests, then only the sources of the service it builds, with `cargo build -p`.

## Consequences

- Binaries are in `target/debug` and `target/release` at the root. Scripts, recipes, workflows and the third-party notices read them there.
- `cargo audit --file Cargo.lock` covers both services in one run, and `cargo clippy --workspace` checks both.
- A change to a dependency of one service can move the lockfile of the other; the tests of both services run for any Rust change.
