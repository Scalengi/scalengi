# ADR 0042 — One Core process, temporary state in memory

7 December 2026 — decided by the owner before 1.0.0.

## Context

ADR 0010 added an optional Redis relay so that several Core processes could share presence, previews and rate counters. No installation uses several Core processes: the published Compose files run one Core, one identity service and one PostgreSQL server. Redis was an extra service, an extra dependency and a second set of tests and settings for no current user.

## Decision

- The Core runs as **one process**. Presence, previews, change notifications, rate limits and progressive sign-in delays live in its bounded memory.
- PostgreSQL stays the only authority: documents, rights, sessions, sequences, leases, revisions and receipts. Nothing temporary is visible without its validated SQL sequence, as before.
- The Redis adapter, its dependency, its Compose file, scripts and tests are removed. `REDIS_URL` and `SCALENGI_MULTI_INSTANCE=true` are refused at startup instead of being ignored, so that an operator who expects shared state is told at once.

## Consequences

- A restart loses only temporary state; clients renew their presence and reconcile with PostgreSQL.
- High availability with several Core processes needs a shared temporary store again. It will be a new decision, with its own tests, when an installation needs it.
