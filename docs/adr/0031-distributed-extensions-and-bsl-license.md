# ADR 0031 — Extensions in containers and the Core under BSL 1.1

8 November 2026. **Status: accepted on 9 November 2026.** Owner's request: stop shipping the extensions with the base tool, distribute them under their own license, add them with a container and a license code, and place the Core under BSL 1.1, converting to AGPLv3 after 4 years. Extends [ADR 0030](0030-open-core-and-compiled-extensions.md) and [ADR 0029](0029-optional-modules-per-organization.md). Execution plan: increment 49.

Decided by the owner: separate distribution, BSL 1.1, the 4-year delay, AGPLv3 as the final license, Inventory and Views included by default, Telemetry distributed in a container, Redis kept but optional. The rest is a proposal to validate with this ADR. Open points are listed at the end.

> **6 December 2026**: in 1.0.0, Views and Cases are no longer part of the Core; Inventory and Feedback remain.

## Context

Increment 49 already moved Telemetry out of the Core into a separately compiled crate, with the `scalengi-full-api` binary (commit `244c4e0`). This step proves the boundary: the Core no longer compiles Telemetry, and its routes, schemas, budgets and background tasks go through a contract. But the extension still runs in the Core's process: adding it means replacing the binary.

The owner wants to add Telemetry without touching the Core. Telemetry lends itself to this: it already has its own ingestion, archive worker and ClickHouse.

State measured on 8 November 2026:

- **Remaining coupling inside the transaction:** five Core extension points run in its transaction: inventory validation, inventory page, report projection, and preparation and completion of a version restore.
- **SQL:** migrations 011 to 018 create the extension tables in the Core manifest. Migration 019 freezes the 5 modules with a `CHECK` constraint. No extension migration modifies a Core table: extensions point to the Core through foreign keys.
- **Web:** `apps/web/src/features/telemetry` stays in the application, composed at build time.
- **Real-time reads:** the interface queries the values by regular polling. Only a variable's history reads ClickHouse.
- **Redis:** required as soon as PostgreSQL is configured, although it only serves to link several API instances. It contains only presence, notifications and expiring counters.

## Decision

### 1. Scope and licenses

| Set | Content | License |
| --- | --- | --- |
| Core | Platform, identity, Modeling, Cases, Feedback, integration of Inventory and Views | BUSL-1.1, then AGPLv3 |
| Extensions | Telemetry | Proprietary commercial |

**BSL parameters:**

- Licensed Work: Scalengi Core, the version concerned.
- Change Date: four years after the first public release of **each** version.
- Change License: AGPLv3.
- Additional Use Grant, draft to be validated:

> You may make production use of the Licensed Work, provided that you do not offer the Licensed Work, or a work derived from it, to third parties as a hosted or managed service giving them access to a substantial set of its features, or as a competing commercial distribution.

Without this clause, the BSL allows only non-production use.

The Inventory and Views libraries stay in their repositories and are consumed as public packages, like Modeling. Their integration (API, rights, tables, pages) belongs to the Core. The Views renderer must leave PolyForm Shield, which is incompatible with a conversion to AGPLv3. The standalone Views product is not concerned. Modeling and `identity-api` must also be relicensed.

The product describes itself as **source-available**. The terms "open source" and "open core" are removed from public communication until a version has reached its Change Date.

### 2. Two repositories

- **`scalengi` (public):** the Core, Modeling consumed as a public package, the extension contract. No commercial extension code.
- **`scalengi-extensions` (private):** the extensions' services and interfaces.

The public repository starts from an initial commit with no history. The current history contains the private archives and stays in the private repository.

### 3. An extension is a container

```text
                          ┌── scalengi-telemetry container ──┐
Browser ───── Core API ───┤  API, ingestion, worker, UI      ├── ClickHouse (optional)
                 │        └──────────────────────────────────┘
                 └────────────────── shared PostgreSQL ───────────┘
```

**An extension package contains:** the service, a manifest (identity, version, compatible contract version, dependencies, tables, routes), the schemas, the SQL migrations and the interface in JS and CSS.

**The customer adds it like this:** they enable the `telemetry` Compose profile, run `migrate`, then enter the license code in **Settings > Modules**.

**Discovery.** `SCALENGI_EXTENSIONS=telemetry=http://telemetry:4100` tells the Core where to find the extension. The Core reads its manifest at startup, then retries: a missing or incompatible extension never prevents the Core from starting. Its routes then answer `503 EXTENSION_UNAVAILABLE`. As long as an extension has never been discovered since the Core started, its routes are unknown and answer `404` (observed). The Core refuses an incompatible contract version, a duplicate identifier and a route that conflicts with another.

**Gateway.** The browser talks only to the Core, the only exposed entry point. The Core applies session, CSRF, budgets, module check and body limit, then forwards the call with a signed context: user, organization, request identifier, 30-second expiry. The secret is specific to each extension.

**Rights.** The signed context identifies the caller; it does not authorize them. The extension opens its own transaction, rechecks membership and rights, and stays subject to RLS. It uses a dedicated SQL role, limited to its tables and to the Core reads it needs.

**Reusing the Core.** The service links the `scalengi_core_api::sdk` library for shared reads (rights, elements, inventory). The owner holds the rights on both sides. Consequence: an extension is bound to a Core contract version, checked at discovery.

### 4. Extension points across the network

| Point | Mode | If the extension does not answer |
| --- | --- | --- |
| Inventory page, report projection | Read call before the response | Result without overlay |
| Inventory validation | Synchronous call before commit | `503` refusal, if the module is enabled for the organization |
| Restore preparation | Read before the restore | `503` refusal, if the module is enabled for the organization |
| Restore completion | **Durable event** written in the Core's transaction, delivered afterwards | Delivery retried automatically |

Note: for the inventory page and reports, the extension returns only the values to overlay; the Core computes the result itself. Restoring a version is therefore no longer atomic with Telemetry. The event is idempotent and carries the state it needs. Between the commit and the delivery, an indicator can be temporarily missing on a restored element.

### 5. Interface loaded at runtime

- The extension publishes an ES module and its styles, served by the Core under `/extensions/<id>/`. They stay on the same origin: the `script-src 'self'` CSP is not relaxed.
- The Core publishes stable modules for React and the Web contract under `/host/v1/`. The extension declares them as external dependencies: a single React instance.
- The shell loads the available extensions before its first render. The list no longer changes afterwards, which preserves the hooks rule of the current contract.
- Styles respect the isolation of ADR 0012.

### 6. Data

- PostgreSQL stays shared: extension tables reference organizations, processes and elements, under RLS.
- `db/manifest.json` keeps only the Core. Files 011, 012, 013, 014, 017 and 018 are copied **unchanged**: Inventory (011) stays in the Core, Telemetry takes the others. Cases (015) and Feedback (016) stay in the Core (decision of 9 November 2026).
- A new registry `extension_migrations(extension, version, sha256, applied_at)`. An existing database is adopted by carrying over what is in `schema_migrations`, after comparing checksums and without replaying DDL.
- Core migration 020 opens `organizations.modules`: the closed constraint is removed, and keys are validated against the known extensions. An unknown key is kept but inactive, which preserves the configuration when an extension is removed.
- A `migrate` subcommand replaces `tools/migrate.ts` for the operator, with the same guarantees: runtime role refused, lock, SHA-256 checksums. DDL remains an operator action.

### 7. Telemetry: real time and history

- **Current value:** PostgreSQL, by primary key. ClickHouse is not suited to many small reads per second.
- **Display:** a pushed stream (SSE) replaces polling. The service broadcasts new values to its subscribers, with rights rechecked.
- **History:** ClickHouse, when configured, also serves replay at a given time and the historical context, in addition to a variable's series.
- **Ingestion:** each value is still written first to the PostgreSQL journal. No change without a high-volume measurement.

### 8. Distribution

Three Compose profiles: none for the Core alone, `telemetry` for the service, `telemetry-archive` to add ClickHouse with its official container and volume. ClickHouse is never embedded in the extension's container. Removing an extension keeps its tables, intact and inactive.

### 9. License code

- A token signed with Ed25519 by a proven library. It carries the customer, the extensions covered, the expiry and the signing key identifier. The private key stays out of every repository.
- Offline verification, with no network call, suited to closed networks.
- Verification belongs to the extension: the public Core knows nothing about licenses. The extension reports its state at discovery.
- Entered in the administration, or through an environment variable or a file for automated deployments.
- An active extension must therefore be available, covered by the code and enabled by the organization.
- A missing, invalid or expired code disables the extension. Data stays intact, the Core stays available and no token is written to the logs.

This mechanism makes compliant use simple: it does not prevent a determined modification of the binary. The legal protection remains the license agreement.

### 10. Optional Redis

**Priority confirmed by the owner on 11 November 2026:** move forward on the Core without extensions or Telemetry; postpone steps 5, 6, 7 and 9 with no date, and prepare step 8 independently. Step 8 now has a local candidate implementation. The increment 49 plan holds the scope and the recipes.

Without `REDIS_URL`, presence, notifications and counters live in memory, for a single API instance: real-time collaboration stays the same. With `REDIS_URL`, the current behaviour links several instances. The base installation becomes PostgreSQL, the API and identity.

Several instances without Redis would not share their presences or counters: the operations documentation says so and `SCALENGI_MULTI_INSTANCE=true` requires Redis. This explicit setting does not detect undeclared external deployments. A restart resets the local counters to zero. Local structures are bounded and purged; when full, they refuse new keys rather than bypass an active protection.

Redis serves coordination between instances and prepares a future high-availability architecture, with or without Telemetry. It is not enough to make the platform highly available: redundancy of the APIs, PostgreSQL and identity, traffic distribution and Redis failover need a separate operational qualification. An explicitly provided Redis configuration does not allow collaboration to fall back silently to local memory on failure.

The number of Telemetry variables does not by itself decide whether Redis is needed. The scenario of 1,000 variables per canvas will be assessed when the work resumes, according to observation frequency, readers, broadcasting and rendering. Accepted observations stay durable in PostgreSQL; Redis Pub/Sub does not replace their journal and ClickHouse remains optional for history. Step 8 creates no Telemetry infrastructure.

### 11. Trust

Only trusted extensions, delivered by the publisher, are admitted. Third-party extensions would require another ADR, notably on the SQL role and running interface code on the same origin.

## Alternatives rejected

- **A single full image with compiled extensions (state of commit `244c4e0`):** the cheapest, but all paid code is shipped to everyone, and a Telemetry update forces a Core update.
- **Dynamic libraries:** Rust has no stable ABI, and loading requires `unsafe`, which `unsafe_code = "forbid"` prohibits.
- **WASM:** would require carrying transactions, RLS and locks across a host boundary, with no current need.
- **One PostgreSQL database per extension:** would break the foreign keys and RLS towards the Core's data.
- **ClickHouse inside the extension's container:** mixes the service's lifecycle with the data's.
- **ClickHouse for the current value:** unsuited to frequent single-row reads.
- **FSL-1.1:** simpler, but converts after 2 years to a permissive license. The owner prefers 4 years, then a copyleft license.
- **Immediate AGPLv3:** lets a competitor host the product as soon as it publishes its sources.

## Consequences

- Telemetry is added and updated without touching the Core, at the cost of a container and a gateway to operate.
- The in-process `Extension` trait becomes the implementation of a versioned HTTP protocol. Any break requires a new contract version.
- Restoring a version becomes recoverable, rather than atomic, as far as Telemetry is concerned.
- The rule "no new service just to move code" does not apply here: the goal is separate distribution.
- External contributions require a CLA.
- The Modeling format and the collaboration protocol do not change.

## Open points before publication

1. Legal validation of the Additional Use Grant and of AGPLv3 as the Change License. The BSL requires a license compatible with GPL v2 or later; this compatibility must be confirmed.
2. Text of the CLA.
3. Availability of the `@scalengi` scope on npm, to replace `@corentinpetitdemange`.
4. Commercial agreement, including what happens to an expired license (possible grace period).
5. **Settled on 9 November 2026:** Cases and Feedback stay in the Core, like Inventory and Views. Only Telemetry is a containerized extension.
6. Visibility of the `scalengi-telemetry` image. Proposal: a public image, so only one code has to be passed on. Consequence: the binary and the minified JavaScript can be retrieved. The alternative is a private registry with per-customer access.
