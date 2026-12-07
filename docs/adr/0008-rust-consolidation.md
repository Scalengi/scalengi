# ADR 0008 — Consolidating the Rust Core

10 October 2026, requested by the owner before PostgreSQL identity and Redis. Completes ADR 0007 without changing the Modeling protocol or storage.

## Decision

The HTTP transport validates the body, cookies, Origin/CSRF and parameters, then calls an application use case. `application/` owns the authenticated context, typed commands, validation of response projections and the transaction boundary: membership and rights reread under the same locks, orchestration, COMMIT before responding. SSE reads and the cleanup of a revoked session go through the same application layer.

Modules remain concrete PostgreSQL implementations grouped by responsibility. Their explicit public APIs are the only entry between modules; their storage files are private. No generic port for each SQL query. The domain stays pure. The future Redis adapter will be introduced at the application level of temporary collaboration, never as an authority for rights, receipts or commits.

Application errors do not depend on Axum; their HTTP/SSE conversion belongs to the transport. The session context is independent of HTTP headers. Composition builds the implementations and validates the configuration before any external connection.

A versioned route manifest in `services/core-api/protocol/routes.json` defines operations, methods, paths and schema names. The Rust router and the OpenAPI generator consume it. Schemas stay exported from the public contracts package; no TypeScript server source is an authority for the Rust server.

The former TypeScript server is removed once the useful recipes target Rust. TypeScript remains allowed for operator tools, identity fixtures, test clients and contract generation. These tools contain neither an alternative business server nor a way around runtime authorization.

## Threats and validation

Actors: independent accounts, memberships and catalog roles, sessions from several tabs and instances. Risks: forged tenant, right revoked during a stream, response before commit, leak of technical details, contract drift, private import bypassing a policy.

Keep the existing migrations and data. Check Rust imports by AST in CI, with negative cases; contracts and native fixtures; real PostgreSQL HTTP tests of refusals, atomicity, conflicts and collaboration across accounts, documents and instances; restore. No load gain, active Redis or production availability is inferred from this consolidation.
