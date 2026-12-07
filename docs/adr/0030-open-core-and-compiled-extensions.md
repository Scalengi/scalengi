# ADR 0030 — Open core and compiled extensions

7 November 2026. Decision requested by the owner: prepare a first stable **open core** version, limited to the Core and Modeling, light and safe. The other modules will become extensions, possibly paid ones. Completes [ADR 0029](0029-optional-modules-per-organization.md) without replacing it. A further change is proposed by [ADR 0031](0031-distributed-extensions-and-bsl-license.md): extensions outside the public repository and the Core under BSL 1.1.

## Context

ADR 0029 makes Telemetry, Inventory, Views, Feedback and Cases switchable **per organization**. Their code was still compiled into the Core:

- the Modeling editor imported Telemetry, Cases and Feedback directly (14 imports found in `Editor.tsx`, `ElementInspector.tsx`, `use-canvas-decorations.tsx`, the home page, the shell and the settings);
- the Rust Core still depended on `scalengi-telemetry`, a private package with no redistribution right;
- `@scalengi/contracts` re-exported the contracts of every module, including the Telemetry package's. They were therefore shipped in every Web bundle.

The Core could therefore be neither published under an open license nor slimmed down.

## Decision

1. **Two editions from the same sources.**
   - The full edition stays the default.
   - The Core edition builds without any optional module: `pnpm --filter @scalengi/web build:core` and `cargo build --no-default-features`.
   - Organization switches can only reduce the compiled set.
2. **Web: a single extension contract** in `apps/web/src/extensions/contract.ts`.
   - The shell receives navigation, pages, home panels and settings sections.
   - The editor receives toolbar actions, a header action, decorations, element sections, an inspector panel, a guidance message, a bottom panel and an **activity**.
   - An activity is an extension temporarily taking over the canvas: read-only, intercepted selection, mode policy.
   - The Core knows only this contract.
3. **Composition through package entries.**
   - `#scalengi/installed-extensions` (shell) and `#scalengi/installed-modeling-extensions` (loaded with the editor only) are declared in `apps/web/package.json`.
   - The `scalengi-core` condition resolves them to empty lists.
   - The `installed*.ts` files are the only ones allowed to import `features/<extension>/{extension,modeling}`.
4. **Separate contracts.**
   - `@scalengi/contracts` now contains only the Core.
   - `@scalengi/contracts/extensions` groups the modules' contracts.
   - `@scalengi/contracts/protocol` produces all JSON Schemas for Rust and OpenAPI; the Web never imports it.
   - The published schemas and the OpenAPI are unchanged.
5. **Rust: Cargo features.**
   - Graph: `full` = `telemetry`, `inventory`, `views`, `feedback`, `cases`; `telemetry` → `inventory` → `views`; `feedback` → `views`.
   - `scalengi-telemetry` becomes optional.
   - `editions.rs` exposes the compiled set: a missing module is reported as disabled in `/workspace`, refused with `MODULE_DISABLED` on its routes, and `MODULE_NOT_INSTALLED` (409) is returned on an attempt to enable it.
   - `/platform` announces only the compiled packages.
   - A Core binary refuses a ClickHouse archive configuration at startup.
   - The ingestion route answers 404.
6. **Automatic check.**
   - `scripts/check-architecture.mjs` reads `editions` in `config/import-boundaries.json`.
   - It refuses any import of a feature, package or extension contract from the Core.
   - It also refuses importing an extension entry outside the composition, and an undeclared `#` entry.
   - Running it against the earlier code finds the 14 couplings again.

## Consequences

- No change of API, SQL schema, Modeling format or collaboration protocol. Data stays in the same tables.
- **Migrations 011 to 019 still create all the module tables.** A Core database therefore contains empty tables. Moving them to extension-specific migrations is separate work, which requires an adoption strategy for existing databases.
- The activity contract normalizes a few rare editor interactions. They are listed in increment 47.
- Extensions stay in this repository as long as their license and distribution are not decided. Moving them to separate repositories will only require moving their folders and their composition entries.
- Out of scope: dynamic code loading, extension store, licenses and billing.

> **6 December 2026**: in 1.0.0, the Core includes Inventory and Feedback (ADR 0034); Views and Cases are removed, and the migrations are consolidated into one baseline.
