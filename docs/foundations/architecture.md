# Platform architecture

Rust API: [ADR 0007](../adr/0007-rust-backend-and-modeling-boundary.md). Consolidation: [ADR 0008](../adr/0008-rust-consolidation.md). One deployable modular Core API, a PostgreSQL business database, a separate Rust/PostgreSQL identity component maintained in this repository ([ADR 0009](../adr/0009-identity-postgresql.md)) and a React/TypeScript front end. No extra service just to move code around.

## Direction and responsibilities

`http → application → public modules / domain`. Composition builds the concrete implementations and validates the configuration before connecting. Transport owns parsing, Origin/CSRF, cookies, body limits, error mapping and SSE; it imports no SQL storage, business module or domain. The application owns typed commands, the authenticated scope, transactions and commit before response. SSE reads and revocations go through the same policies as HTTP.

```text
services/core-api/rust/
  composition.rs                 construction and life cycle
  config.rs                      validated configuration, no exposed secrets
  context.rs                     session and editor context, no framework
  http/                          HTTP/SSE adapters and transport errors
  application/                   commands and transactional orchestration
  modules/<domain>/
    public.rs                    explicit cross-module surface
    repository.rs                concrete PostgreSQL policies and use cases
  infrastructure/                PostgreSQL connection, identity client, in-memory temporary state
  domain/                        Modeling invariants without I/O
  protocol.rs                    contract validation and shape registry
services/core-api/protocol/       route manifest and versioned exports
services/core-api/tools/          operator CLI, never a business server
apps/web/src/features/<domain>/   features with a public.tsx entry
```

The organization, catalog, documents, collaboration, inventory and feedback modules own their queries and tables; cross-module calls go through `public.rs`. Constraints between domains are explicit in the migrations. Simple storage and orchestration stay in a concrete module. Extract a port when a real adapter or an independent responsibility justifies it; no empty trees and no systematic interface per function.

The domain knows nothing of HTTP, React, SQL or files. Its failures and shape registry are independent of adapters. Application errors are categories without Axum; transport turns them into HTTP/SSE. The session context passes no provider privilege to organizations.

## Contracts and libraries

`protocol/routes.json` defines every method, path, operation and schema name. The Rust router and the OpenAPI generator consume it. Client contracts in `packages/contracts` provide the public versioned schemas, exported and checked for Rust. Native fixtures also check behaviour, not only the JSON Schema.

Modeling owns its rendering, shapes, icons, sizes, routing and React Flow controls. Host styles stay inside `@scope ([data-scalengi-ui]) to ([data-scalengi-package])`, checked by a PostCSS AST pass. `PackageMount` closes this scope; `HostSlot` reopens it only for a business extension. Theming goes through the public HSL variables, with no private selector ([ADR 0012](../adr/0012-host-style-isolation.md)). An internal defect is fixed and released in the standalone package; the platform consumes only its public exports.

## Collaboration and security

A room is one organization and document; each participant has a separate editor session. Identity is checked again during streams; memberships and rights are read again under lock in each transaction. PostgreSQL owns structured data, revisions, receipts and atomic generation tokens. The in-memory temporary state of the Core process relays presence and previews with a TTL, one shared subscription per organization and document, and notifications after commit ([ADR 0042](../adr/0042-single-core-process.md)). SQL sequences and deadlines filter temporary payloads; no authorization or commit success can come from temporary state.

Parameterized SQL, a runtime role that owns nothing and is subject to RLS, a scope local to each transaction, deny by default. Technical logs and responses are masked. Migrations are operator actions, backed up and tested.

## Checks in force

`pnpm check:architecture` analyses TS imports through the AST and runs Rust `syn` checks on current sources, with negative cases: SQL bypass from HTTP, business dependency on Axum, private cross-module import and orchestration import from infrastructure. Private APIs are also protected by Rust visibility. Domain purity has its own check. The CSS guard and its negative cases check the visual boundary. The JSON map helps navigation; it is not an import analysis.

Contracts and OpenAPI, the native Modeling corpus, PostgreSQL HTTP tests, restore, rustfmt/clippy, TS types and audits check behaviour. These checks certify neither the absence of every security defect nor production capacity.

## Identity storage

`services/identity-api` is a Rust authentication provider adapted to PostgreSQL. It keeps the axum-login/tower-sessions protocol and passes no organization right. Separate database and SQL role, versioned operator migrations, restore with session invalidation. The Core keeps its closed-list HTTP adapter. See ADR 0009 and the component README.

## OData feed tokens

The read-only OData feed (`/odata/v1`) is authenticated by personal or organization feed tokens, sent as Bearer or as the Basic password that Excel and Power BI ask for, with the rights of the account that created them ([ADR 0038](../adr/0038-odata-feed-inventory-source.md)). A Bearer never authenticates workspace or identity routes; the REST API uses the session cookie with Origin and CSRF checks.

## Other modules

Cases (case tracking on diagrams, [ADR 0023](../adr/0023-cases-and-transaction-journal.md)) left the Core in 1.0.0 and may return as an extension.

Repository initialization: [ADR 0024](../adr/0024-settings-and-initial-metamodel.md). The application orchestrates organization creation → actor read again → public Inventory in the same transaction; the organization module does not depend on Inventory.

Feedback ([ADR 0025](../adr/0025-feedback-and-verbatims.md)) is a Core module that owns threads, messages, votes and receipts, and its verbatim analyses. Catalog exposes a public `security_invoker` SQL view filtered by the user and diagram policy; Documents resolves targets through its facade. Forced RLS keeps membership and diagram rights, computed as an authorized set in each transaction. [Contract](../domains/feedback.md).
