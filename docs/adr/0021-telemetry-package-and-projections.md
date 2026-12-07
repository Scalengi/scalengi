# ADR 0021 — Private Telemetry package and business projections

15 October 2026, implemented at the owner's explicit request of 14 October. Completes ADR 0020: extraction now into a private repository, and integration as close to the objects as possible, with minimal configuration.

## Decision and ownership

A separate Telemetry repository versions the Rust numeric kernel, the strict contracts and the client helpers. The platform keeps identity, organizations, authorization, PostgreSQL tables, migrations, associations to contexts and the interface. No login, browser storage, shell, new server or industrial driver in the client library. ClickHouse and the collectors are not delivered in this pre-release.

The canonical numeric contract comes from the private package; `packages/contracts` re-exports it and generates the OpenAPI and the Rust protocol. The Core uses the versioned crate and Web uses the `contracts` and `client` exports. Official private archives are checked by SHA-256, provenance and comparison of the extracted Rust files; no dependency on a sibling repository path.

## Experience

A block offers to associate an existing indicator or to create one on the spot: name, unit, first value. An Inventory record offers to associate a variable with an existing numeric field. Reports reuse that field and their already configured models, with no new source configuration. No semantic association is inferred from a name alone.

A manual business value has a `null` freshness: the declared value holds until it is changed. The explicit durations of existing variables are kept; they stay adjustable in the advanced options. Uncertain or bad quality, absence and staleness stay distinct and never become zero.

## Data, security and concurrency

Canonical associations are immutable, with UUIDs, composite foreign keys and forced RLS. The API authorizes both the variable and the target; editing a diagram does not allow changing a source. References to hidden variables stay opaque; no private UUID, name or value is returned. An old deletion does not remove an association recreated under a new UUID. Four indicators per element, 1,000 associations per process, 10,000 Inventory associations per organization; variables are always capped at 1,000.

Telemetry reads its tables, then provides a temporary overlay to the public Inventory projection ports. Search, filter and pagination apply to the effective values. Canonical records and versions are not rewritten by an observation; explicitly removing an association restores the kept manual value. A source that is still linked but absent, private, stale or of unreliable quality gives an unavailable value, with no silent fallback.

Governance locks serialize associations, quotas and definition changes; observations keep their row lock under the organization's shared scope. Business responses follow the commit. The runtime runs no DDL.

## Drawing and versions

Decorations go through Modeling's public APIs, host slots and bounded styles. Measurement updates notify the subscribers of the affected elements directly, without a React setter on the drawing state. Combined snapshots stay stable and revoked data is purged before notification. Identical projections do not trigger a new report rendering.

A native restore removes and re-adds occurrences internally: the application keeps the current associations, restores the graph, then reinserts only those whose identities are still present, in the same transaction. It does not bring back an old deleted source and does not rewind measurements. Frozen versions and public links gain no implicit access to current values.

## Delivery and limits

Main is protected by pull requests and CI, administrators included. Manual private publication by the owner from main: full validation, separate read-only packaging, then a write job limited to publication. SHA, commit, version, private visibility and the exact file list are checked; an existing tag is refused. No public publication on npm or crates.io and no implicit production deployment.

Grouped refresh every three seconds for indicator contexts, resuming on visibility; no Telemetry push or SSE stream in this increment. Durable historical journal, ClickHouse, dedicated producers and sustained industrial ingestion remain steps 27c–f to be proven. See increment 28 evidence.

## HTTP admission and delivery cache

Periodic reads and collaboration must neither exhaust the write budget nor share the static-file budget. Local 60-second windows: per-peer network budget for login 10, other identity routes 300, static files 1,200, collaboration 3,000, reads 600, writes 300. Per verified actor: collaboration 1,500, opening or closing a live session 30, reads 360, writes 120. Login, writes and sessions are not relaxed. Known read POSTs (report preview, variable snapshot, Telemetry context) join the read budget; a test checks every workspace route against its typed operation. 429 announces `Retry-After: 60`.

A one-year immutable public cache applies only to 2xx GET/HEAD responses for `/assets/` build files with a recognized fingerprint. HTML, API, configuration and errors stay `no-store`; no public cache of user data. Forwarded headers are not accepted implicitly. These in-memory budgets are per instance: proxy/NAT, shared multi-instance limiting and production sizing remain to be tested. This fix is not an industrial ingestion contract.
