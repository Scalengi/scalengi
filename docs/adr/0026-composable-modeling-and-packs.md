# ADR 0026 — Scalengi menus, private engine and pack extension

30 October 2026. Explicit request: rebuild the Scalengi interface with the Modeling package, without its users handling React Flow; then integrate the additional libraries.

Scalengi owns its drawing toolbar and its navigation interactions. It consumes `CollaborativeDiagramProvider`, `DiagramCanvas`, `DiagramToolDock`, `DiagramPalette`, `DiagramInspector` and the `useDiagramEditor` commands. The standalone reader uses `DiagramEditor` without an external provider. The direct dependency on React Flow, and the permission to import it, are removed from the host. Internal components and drawings remain the package's property; no private CSS override.

Local selection has its own callback. The canvas stays mounted when switching normally between reading and editing, with the tool state and framing kept. Temporary case and feedback modes keep their dedicated journeys.

Organization, business capabilities, SIPOC and C4 are added to the catalog. The package's relation constraints are exported as protocol data and validated in the Rust domain: target types, declared relation and no hierarchical cycles. Shared TypeScript/Rust fixtures, organization, rights and palette checks and the atomic journal remain mandatory. No pack JavaScript runs on the server.

## Document and version compatibility

The exact list of all available packs no longer has to match the one stored in each document. An existing non-empty, unique manifest made of known exact versions stays accepted; each shape in the document must belong to a declared family. Duplicates, unknown versions, empty manifests and undeclared families are refused.

Reads keep the stored metadata. When a transaction adds a shape from a new pack, only the missing declaration is added to the manifest, in the same PostgreSQL transaction. The creation producer is not relabelled. Restore, frozen versions and sharing use the same family check. No DDL and no migration of existing occurrences.

Rollback: keep the compatible backend once new packs have been used. A backend that requires the old exact catalog cannot reread these documents. Restoring an older frontend archive is not a complete rollback after new types have been created.

## Security and recipe

Actors: authorized readers and editors, catalog managers; a participant from another organization is refused. Tenant and rights stay checked on the server. Data: existing business documents, links and responsibilities. Threats: bypass through a custom menu, cycle, incompatible relation, a document declaring a missing library, loss of IDs or historical metadata, lock and revocation, and concurrent conflict.

Criteria: tests of the packed package, TypeScript/Rust corpus, contracts and OpenAPI, Web tests, save and reopen with older versions, cycle refusal without an extra revision, cross-organization rights, restore and a desktop/mobile browser recipe. Consume only the officially published and verified archive; local candidates stay separate.
