# ADR 0004 — Persistent catalog and identity adapter

7 October 2026 — adopted for this development increment.

The new API cannot open private catalogs without a verified session and organization. Writing a second hashing and login implementation would go against the architecture direction.

The core therefore receives an IdentityProvider port, implemented by an HTTP adapter to the Rust authentication service, then maintained separately. Its `/api/auth/me` endpoint checks the session on every request and provides the CSRF token. Only login, logout, profile and password are relayed, through a fixed list. Neither global administration nor public registration is relayed. The URL is set by the operator, not by the request. Bounded delays, validated response schema, session cookies only, no credential in the logs. Outages fail closed.

This is an explicit transitional step: SQLite may still be used by the existing identity service in development; no business data is stored there. The maintained port of the identity service to PostgreSQL, and its reproducible distribution, remain required before the production switch.

PostgreSQL owns organizations, memberships, business roles, catalogs, categories, metadata and favourites. External account identifiers are UUIDs; identities are never matched implicitly by e-mail. Memberships are decided by the organization, never inherited from the identity provider's admin role. Creating an organization gives ownership of that organization only.

The monolith's modules own their queries and use cases. Shared infrastructure provides transactions and RLS; public boundaries are checked by AST. The React shell composes separate features and shared accessible primitives. No new business microservice.

Explicit change: deleting a non-empty catalog is refused, to avoid data loss before module export and restore are designed. Names are unique per catalog and organization, compared case-insensitively. Libraries are configurable without fictitious module activation.

Transitional operating bounds are described in running-workspace.md: exhaustive lists under creation limits, so that resources are never truncated silently. Pagination and load are prerequisites for the historical import. The 33 historical icon identifiers are kept; the seven configurable libraries keep their original IDs. Graphic options still "under construction" are not enabled artificially. Catalog settings use an optimistic version. Account settings become a structured page; avatar, detailed colours and languages wait for their adapters.
