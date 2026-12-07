# ADR 0007 — Rust API and Modeling's responsibility

10 October 2026. Decision requested explicitly by the owner. Replaces the TypeScript runtime choice of ADR 0002/0006, without giving up their business guarantees.

## Decision

All platform and collaboration APIs run in Rust. The Core API stays a single modular deployable unit; no proxy to Node, no JavaScript subprocess and no second business writer. React/TypeScript and Node remain tools for the frontend and for generating and testing contracts. Identity is already provided by a maintained Rust service; its PostgreSQL storage remains a condition before production.

During the transition the Rust code lives in `services/core-api/rust/`: composition, HTTP adapter, PostgreSQL and identity infrastructure, organization, catalog, document and collaboration modules, and a Modeling domain without I/O. Dependencies are injected; SQL is parameterized; transactions are local with RLS, rights are re-evaluated, journals and receipts are atomic. The existing TypeScript runtime serves temporarily as a parity reference, never as a dependency of the Rust server or as the target delivery.

Since the consolidation in ADR 0008, the former TypeScript server is removed; the application layer owns transactions and the Rust modules expose their public facades. The temporary reference described above belongs to the initial porting milestone.

## Library boundary

Modeling owns its shapes, pictograms, sizes, routing, React Flow controls and interactions. The platform consumes only the public exports of the versioned package. It does not modify its components, copy the studio or replace its rendering. An internal defect is fixed and published in Modeling. The defect reported on 10 October mainly concerns the palette pictograms; the React Flow controls at the bottom left must stay native.

The platform owns navigation, identity, rights, collaborative transport, structured persistence and business links. Its styles must stay scoped to its own components and not distort Modeling's descendants. Theme adjustments use only the public customization points. A change of icons or geometry is not a host integration task.

Shape definition data is exported at build time from the published version, without importing private or sibling code. Rust server validation follows the native protocol and is checked against the same fixtures as the package; no silent adaptation of IDs or format. Every new version requires a compatibility recipe.

## Collaboration and data

A room is identified by environment, organization and Modeling document. Presence, cursors, selection and preview never cross that boundary. Redis must relay temporary states between instances, with a TTL and broadcast on change. PostgreSQL remains the authority for occurrences, revisions, receipts and the tokens checked at commit. Introducing Redis allows neither saving without rights nor reporting a commit as successful before COMMIT. The Rust port comes first; Redis will be tested explicitly, not announced as active because it appears in this ADR.

## Threats and exit criteria

Actors: organization owner, admin and member; catalog manager, creator and reader; separate sessions of the same account. Data: identity, members, documents, properties and temporary positions. Refused: forged tenant, revoked rights, wrong CSRF token or Origin, expired session, lock held by another session or an older generation, arbitrary mutation path, oversized payload, unsafe cookies and a redirected identity URL.

Exit: every contractual route, Rust tests of invariants and refusals, real PostgreSQL HTTP recipe across accounts, schemas and instances, restore, lint and clippy, formatting, Cargo.lock, dependency audit, CI and a Rust runtime image without Node. Development startup switches only after the parity checks. A build or a documentation pipeline proves neither complete security nor production capacity.
