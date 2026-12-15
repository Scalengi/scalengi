# Documents — public contract v1

Storage decision: [ADR 0005](../adr/0005-modeling-structure-and-transactions.md).

Responsibility: native Modeling occurrences, diagram and version metadata, transactions and the authorized projection. The platform keeps rights and business links; the Modeling package stays independent.

Entry: `services/core-api/rust/modules/documents/public.rs`. Use cases `snapshot`, `commit`, `journal`, `resume`, `searchElements`, `neighborhood`; tenant and actor come from the server-side membership. Public dependencies: catalog/processAccess and authorization/audit. No access to another domain's private tables. Transport contracts in `packages/contracts/src/modeling.ts`; documents and mutations are also validated by the public Modeling core exports.

## Document and transactions

Routes under `/api/v1/processes/:id/document`: GET state, POST `/transactions` with sessionId, lock tokens and transaction, GET `/commits?after=…`, POST `/resume` with pending IDs, GET `/elements` and GET `/elements/:element/neighborhood`. GET elements filters on kind, type, semanticType, parentId, literal search, propertyKey/propertyValue/propertyType (string/number/boolean/null), with an `after` cursor and a limit of 1–100. The neighborhood bounds children, connections and neighbours and reports `truncated`.

Reading an empty document creates no row. Writing follows Catalog/processAccess (Edit or Manage on the diagram); reading follows inherited access or a diagram grant. Origin, CSRF and session are checked; tenant RLS, composite foreign keys, native validation and frozen versions apply. The diagram is locked and the receipt and journal are written in the same transaction as the occurrences and the revision; retries are idempotent and conflicts explicit.

Tables: `modeling_documents`, `modeling_elements`, `modeling_commits`. One occurrence is one row; type, label, parent and endpoints are queryable directly and variable properties are indexed JSONB. No giant JSON graph and no second source of truth. The native key is organization/document/elementId/kind, text IDs are kept, native order is kept. A moved or renamed element keeps its identity.

Presence, gestures and locks are handled by the [collaboration](collaboration.md) domain.

`import_new` is orchestrated by Workspace in the same transaction as diagram creation, native validation, occurrences, journal and the Catalog import receipt. New shapes are filtered by the notations the catalog allows; shapes already present stay editable. Parsers come only from the official Modeling package.

Notation packs: Rust validates organization charts, capability maps, SIPOC, C4 and the declarative relation and cycle constraints. Pack manifests are non-empty subsets of recognized exact versions; every family used must be declared, with the same checks on versions, restores and sharing. [ADR 0026](../adr/0026-composable-modeling-and-packs.md).

## Decorations, approval and public links

Canvas projection `/processes/:id/canvas-projection`; approval circuit per catalog (GET/PUT `/catalogs/:id/validation`, optionally per category) and read through GET `/validation`; progress in GET `/draft`; public links GET/POST `/public-shares` and DELETE `/:share`; anonymous reading `/api/public/processes/:token`. Public entries `canvas_projection`, `validation_config`, `catalog_validation`, `save_catalog_validation`, `circuit_enabled`, `review_progress`, `public_shares`, `create_public_share`, `revoke_public_share`, `public_read`. The private modules `decorations.rs`, `reviews.rs` and `shares.rs` own this data. A public link stops answering when its entry is archived and works again after restore. [ADR 0018](../adr/0018-process-decorations-and-navigation.md).

Published reading: the private module `reading.rs` decides whether a person reads the current work or a frozen copy (the published version, or the version a validator must decide on). The document, resume, RACI matrix, responsibilities, element links and canvas projection serve the copy to readers; element search and neighbourhood answer `403 PUBLISHED_VERSION_ONLY`. Public entries `reader_snapshot`, `reads_copy`, `describe_reading` (fields `reading`, `published`, `changed` of the context).

Validators: a workflow decides its steps in order or in parallel, and an administrator may decide any open step ([ADR 0044](../adr/0044-approval-order-and-administrator-decision.md)); `reviews.rs` sends personal circuit notifications (`notify_step`, to every open step, and `notify_authors`) through `notifications::notify_member`; `versions.rs` refuses an identical submission or publication (`DRAFT_UNCHANGED`), accepts `withdraw` and records the step of an approval; `restores.rs` counts what a restore changes.

## Versions

`versions.rs` owns the draft, the frozen native copies, frozen metadata and the transition journal, exposed only through `public.rs`. A diagram has one draft (the current document) and at most one published version. Routes: GET `/processes/:id/draft` (state in progress or in approval, proposal, progress, last refusal, what the actor may do), POST `/draft/submit`, `/draft/publish`, `/draft/withdraw` and `/draft/decisions`; GET `/processes/:id/history` (paged versions that were in force) and `/history/:version` (one frozen copy and its journal). With a circuit, Submit freezes the proposal and the last approval publishes it; without one, a manager publishes. Publishing supersedes the previous publication in the same transaction. Tables `process_versions` (with `published_at` and `superseded_at`) and `process_version_events` (forced RLS, runtime rights limited to state columns). Business statuses follow the publication under a circuit. [ADR 0043](../adr/0043-published-version-and-single-draft.md), which replaces the lifecycle of [ADR 0015](../adr/0015-process-versions.md).

`reading.rs` decides what each person reads. Readers read the published copy. Writers read the draft, except from a page that shows the published version: the header `X-Scalengi-Reading: published` (also on the live stream) makes them read the published copy like a reader, read-only; it only ever narrows what a request reads. The web client sends it until the writer opens the draft. GET `/processes/:id/draft` also returns `lastEdit` (who changed the drawing last, and when) for the banner.

`changes.rs` exposes `changes`: GET `/processes/:id/changes` (paged, at most 100) compares the draft with the version in force, element by element by stable ID. Each element is added, removed or changed; a change says what changed: label, type, ends, properties, parent, responsibilities, links, or layout only (position, size, style, waypoints, anchors, text placement). The split reads the generic document fields, so notations need no list of their own. Record name, description and category are compared too. With `proposal=true` it compares the proposal in approval instead of the draft (409 `DRAFT_NOT_IN_APPROVAL` without one), for its validators. The web side-by-side view and the editor toggle outline elements through the package presence API, so no Modeling change is needed. Same rights as the draft: readers get 403 `PUBLISHED_VERSION_ONLY`.

`versions.rs` exposes `follow_draft`, called after a document transaction, a responsibilities or links save and a record update. When the draft is in approval and the change has meaning (same comparison), it freezes a new proposal, gives both copies a `revise` event and `reviews::restart` opens a new review row at the first step with the writer added to `contributors` (migration 004). Layout-only changes return without effect. Contributors cannot approve without `author_can_validate`, and a designated validator who became a contributor leaves the step to the backup.

`restores.rs` exposes `restore_preview`, `restore_version`, `restoration_receipt`: GET `/history/:version/restore-preview` and POST `/history/:version/restore`. A reason and a live session are required for a first run; a retry is accepted only after rights are checked again and the receipt compared. Backup copy (internal, never listed) and restore of graphs, metadata, responsibilities and links are atomic; the status is left as it is; four revisions are compared, and another lease blocks. The journal holds two ordinary native commands. [ADR 0017](../adr/0017-restore-and-process-links.md).

## Responsibilities

`responsibilities.rs` provides `responsibilities`, `save_responsibilities`, `responsibility_subjects`, `responsibility_revision` and `responsibility_snapshot`. Organization provides the directory and labels. GET/PUT `/document/elements/:element/responsibilities`: direct list (32 at most), inheritance from ancestors (512 at most, with `truncated`), rights and an independent revision; PUT replaces atomically with a revision check. GET `/processes/:id/responsibility-subjects` exposes only member and function IDs and labels to the diagram's readers. Quota: 10,000 assignments per diagram. Deleting an occurrence cascades its assignments; foreign keys prevent silent deletion of members or functions. Versions hold frozen responsibilities and labels. Rights never depend on responsibilities. [ADR 0016](../adr/0016-object-responsibilities.md).

`responsibility_matrix` exposes GET `/processes/:id/responsibility-matrix` (direct assignments and two consistent revisions), shown in a filterable, resizable bottom panel with CSV export.

## Links

`links.rs` exposes `element_links`, `save_element_links`, `version_element_links`, `link_revision`, `link_snapshot`, `visible_links`; Catalog resolves accessible targets and searches before paging. GET/PUT `/processes/:id/document/elements/:element/links`, GET `/processes/:id/link-targets` and GET `/processes/:id/history/:version/elements/:element/links`. Limits: 32 links per occurrence, 10,000 per diagram, search 20 per page; independent global revision, explicit conflicts. A list with hidden links cannot be partly replaced. Frozen IDs, current labels and rights; a link grants no permission. Links to diagrams, to inventory objects and to external pages are kept apart.

An external link ([ADR 0045](../adr/0045-external-links.md)) holds its own label (1 to 120 characters) and address; `targetId` then identifies the link itself. The server accepts HTTP(S) addresses with a host, without credentials, up to 2,000 characters, and at most 10 external links per element. They are frozen, compared and restored with the other links, follow the rights of the diagram, and are absent from public links and from BPMN exports. The web application opens them in a new tab with `noopener noreferrer`.

## Web integration

Business actions mount in HostSlot; a single `DiagramInspector` whose public `panel` descriptor provides the business content (metadata, details, versions, feedback). The host owns its toolbars through public Modeling commands, with an editing bar and a reading bar. Readers are forced into reading mode; governance actions are absent there. `DiagramEditor` serves live reading and frozen copies, `Workbench` editing. Presentation mode navigates by connections and native order, through the package's public framing API. Business properties share the primitives of `apps/web/src/shared/property-controls/public.tsx`.

The metadata draft belongs to the editor and survives replacing the inspector content. It is kept in the tab's session storage, under an organization/account/diagram key separate from the diagram checkpoint, and validated before reuse. Saving uses the draft's starting version and keeps the input on conflict. The server context and rights remain the authority.

`showMinimap` (default false) comes from the account preference and is never written into the document.
