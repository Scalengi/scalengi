# Rust Core API

The platform server is the `scalengi-core-api` binary: Axum/Tokio, PostgreSQL through SQLx, and an HTTP adapter to the Rust identity service. No Node, embedded JS engine or business proxy is needed at run time. The front end is React/TypeScript.

## Structure and boundaries

- `rust/composition.rs` builds and injects the pool, identity, protocol metadata and bounded limits.
- `rust/config.rs` validates every setting before connecting, with no sensitive details in errors.
- `rust/context.rs` defines the session projection, independent of the provider and headers.
- `rust/application/` owns typed commands, scope authorization, orchestration, transactions and COMMIT. SSE reads and cleanup after revocation also go through it.
- `rust/http/` owns routes, parsing, Origin/CSRF, headers, timeouts and SSE streams. A handler never changes a table directly.
- `rust/modules/authorization/public.rs` establishes actor and organization from identity and current memberships; the client tenant is a selection, not an authorization.
- `rust/modules/organization/public.rs` owns members, functions, access roles and their public directory.
- `rust/modules/catalog/public.rs` owns catalogs, metadata and the public diagram access policy.
- `rust/modules/documents/public.rs` owns structured occurrences, public reads, revisions, versions and atomic receipts.
- `rust/modules/collaboration/public.rs` owns sessions per diagram and tab, selection and generation tokens; a preview never saves the graph.
- `rust/modules/inventory/`, `feedback/`, `notifications/` and the others follow the same pattern.
- `rust/domain/` has no HTTP, PostgreSQL, network or file. The reducer checks preconditions and native invariants; its errors are mapped at the application boundary. The registry is a read port.
- `rust/infrastructure/` implements PostgreSQL, identity and the in-memory temporary state. Parameterized SQL; no client value is used as an SQL identifier.
- `protocol/` holds the schemas and definitions exported from the published package, and compatibility fixtures.

Module implementations are private in `repository.rs`; cross-module imports use only `public.rs`. Simple SQL and PostgreSQL use cases stay in their concrete module: no empty interface per query. Composition is the only service constructor; HTTP does not know the pool.

`protocol/routes.json` is the authority for paths, methods and operations: Rust routing and OpenAPI generation consume it. The OpenAPI document is served at `GET /api/v1/openapi.json`. Schemas are exported from `@scalengi/contracts`. `tools/migrate.ts` is an operator CLI with a separate DDL role; test clients and identity fixtures are TypeScript, with no alternative business server. `tests/rust-app.ts` starts the native binary and isolates its environment from development variables.

## Security invariants

PostgreSQL role `scalengi_app`, without table ownership, SUPERUSER or BYPASSRLS. `app.user_id`/`app.org_id` are local to a transaction, with no leak between pool connections. Membership and permissions are read again after the organization lock; removing the last owner is refused. Mutations require the exact Origin and a CSRF token compared in constant time. Streams check identity and rights again; their revocation cleans up the owned session. Filtered cookies, HttpOnly/SameSite/Path; Secure and the Host prefix in production, Domain forbidden. Identity at a fixed URL, HTTP redirects not followed; 64 KB response and 4 s timeout (40 s for administered discovery and the OIDC callback). The SSO configuration is the only identity administration relayed, through a closed list and the global identity role, unrelated to organization roles. See [the identity contract](../../docs/domains/identity.md).

Inputs are validated by versioned schemas and native refinements; limits on payloads, numbers, paths and graphs. Locks are checked in the commit transaction, after receipt deduplication. UI rights and the temporary state grant no authorization. Logs carry no cookie, password, SQL or payload; technical errors are masked. Limits per actor and real IP, bounded memory and streams; no proxy header is trusted implicitly (`TRUSTED_PROXY_IPS`). The server closes connections whose request head does not arrive within 15 seconds and serves at most 2,048 connections at once. Current budgets are protections, not an announced production capacity.

## Build and check

Rust 1.100.1, exact dependencies and the workspace `Cargo.lock` at the root, shared with the identity service; binaries land in the root `target/`. From this folder:

```sh
cargo build --locked
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo audit --file ../../Cargo.lock
node export-protocol.mjs --check
node tests/export-native-fixtures.mjs --check
```

The last two commands need the locked pnpm install and the contracts build. From the root, `python3 scripts/test-workspace.py` uses only the throwaway test database on 5458; port 5459 belongs to development. See [ADR 0007](../../docs/adr/0007-rust-backend-and-modeling-boundary.md) and [ADR 0008](../../docs/adr/0008-rust-consolidation.md).

Start with `DATABASE_URL`, `IDENTITY_URL` and `PUBLIC_ORIGIN` together; in production `PUBLIC_ORIGIN` must be HTTPS. `WEB_ROOT` is an optional absolute path to the web build; `HOST`/`PORT` control the listener. The Docker image ships only the binary and the web assets, under a non-root UID. `--healthcheck` checks readiness over loopback.

References for the versions used: [Axum](https://docs.rs/axum/0.8.9/axum/), [SQLx transactions](https://docs.rs/sqlx/0.8.6/sqlx/struct.Transaction.html), [JSON Schema validation](https://docs.rs/jsonschema/0.58.6/jsonschema/). The HTTP/file reference resolver is disabled: internal schemas trigger no I/O.

Collaboration: one Core process keeps the temporary state (presence, previews, counters) in memory ([ADR 0042](../../docs/adr/0042-single-core-process.md)). SQL sequences, leases and fencing stay authoritative.

Metadata concurrency: PUT on a diagram requires `version`, with an atomic increment and a 409 `PROCESS_VERSION_CONFLICT` without writing. The Modeling revision is independent. Searches `/catalogs/search`, `/members/search` (administration) and `/roles/search`: page 1–10000, limit 1–50, literal search up to 120 characters; rights before COUNT/LIMIT. See [ADR 0011](../../docs/adr/0011-metadata-concurrency-and-pagination.md).
