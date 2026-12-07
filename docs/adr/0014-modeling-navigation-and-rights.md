# ADR 0014 — Modeling journeys and process rights

Accepted on 10 October 2026, in the authorized Modeling follow-up; Inventory and Views excluded.

The full registry keeps every published definition so that older elements can be read. The native palette exposes a separate public selection, derived from the catalog. New shapes are also checked by the server; changing the palette does not delete any existing element. Historical families that are not provided stay marked as unavailable.

The process name is the platform metadata shown in the header and in exported file names; the document's native title stays separate data in the journal, so that an intent in progress is never changed silently. Renaming and status changes go through the PostgreSQL versions and do not rewrite the graph. The host shows the distinction.

Process permissions: read or edit, per member or role of the same organization. They can add access to a process without exposing the catalog's other documents. The catalog's owner and manager administer the grants; an editor does not delegate their rights. Revocation runs under the exclusive organization lock; reads and SSE are re-evaluated; searches and counters are filtered before pagination. Catalog rights stay inherited, with no implicit deny.

Imports: the package parses and converts in the browser, with bounds and warnings; the Rust server revalidates the document and writes it to a new process in an atomic transaction. A stable import identifier prevents duplicates on retry; no file ID automatically becomes a business identity. Graphic exports use the package's public functions, without rebuilding the rendering in the host.

Plan and evidence.

Revocation parity: owning a process does not by itself give read access once the catalog rights are withdrawn. An explicit process permission can add that access. Anonymous public sharing is separate work; this decision publishes no document.
