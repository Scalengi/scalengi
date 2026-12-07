# ADR 0005 — Modeling: structured occurrences and transactions

9 October 2026 — accepted for the increment requested by the owner.

Modeling stays independent. The platform consumes the single alpha.2 package and uses `/core` on the server, `/react` on the client and `/libraries` for an identical registry. No additional service.

A process owns one document whose ID is the process's. `modeling_documents` holds the schema, package version, libraries and revision. `modeling_elements` holds each node or link with its key (organization, document, occurrence), its kind, type, label, parent, endpoints, position and size; properties and style are validated JSONB. The native document is rebuilt with no double source of truth between JSON and tables. Composite, deferred foreign keys enforce the same tenant and document, and node-type endpoints. Indexes serve search, parenthood, neighbourhood and properties. Element IDs remain bounded text: Modeling accepts values other than UUIDs.

Each transaction locks the process row, then checks the catalog's public rights, loads the revision and calls `applyTransaction`. Independent fields can merge; a changed field returns 409. Only modified occurrences are written. The revision and the receipt/journal are committed atomically. A retry with the same UUID and content returns the receipt; different content is refused. The HTTP journal is the durable source for catching up and does not depend on in-memory broadcasting. It is kept without purge in this increment. Cursors and gestures are not persisted.

Reads, queries and the journal apply the same rights; mutations are reserved to the process owner or to Manage. RLS isolates tenants as well. A reader does not create a document implicitly: the empty state at revision 0 is read without side effect; the first transaction creates the record.

Views will be connected to this public projection API, without access to private tables. A graphic occurrence stays distinct from a shared business object; deleting an occurrence does not delete that object. Views/Inventory associations wait for their canonical tables; no free link to an unverified target. The historical `process_view_links` link needs an explicit migration, because its target is a process and not a Views instance.

Limits: presence and locks, WebSocket, migration of historical data, published versions, user replay and codecs in the UI are separate steps. The official archive from the alpha.2 publication workflow is distributed in `vendor`, with SHA-256 and pnpm integrity checked, without a sibling-folder dependency or CI credential.

CSP: only the elements' style properties allow inline values, which React Flow coordinates and transforms need. Inline scripts and inline style sheets remain refused; the package's style sheets are compiled into local assets. Browser tests run with this CSP and report console errors.

Addendum of 9 October: presence, gestures and locks are now connected by ADR 0006. The journal remains the durable authority; the transport becomes SSE/POST and requires a session context with lock tokens for saves. Presence and preview data are stored separately with an expiry, never in the native document.
