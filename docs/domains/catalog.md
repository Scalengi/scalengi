# Catalog — public contract

[ADR 0004](../adr/0004-identity-and-catalog.md), [ADR 0011](../adr/0011-metadata-concurrency-and-pagination.md), [ADR 0041](../adr/0041-category-rights.md).

Responsibility: discovery, categories and the life cycle of resources (diagrams, called processes in the code); it does not own the document geometry.

Invariants: filtering by permissions; stable identifiers; explicit publication and deletion; bounded, revocable public sharing.

## Web entries

`features/catalog/public.tsx` exposes management; `ProcessExplorer.tsx` filtered browsing. Explorer filters (search, catalog, category, status, favourites, owner, modification and page) live in the route and are kept by the diagram's back link. Search starts after 300 ms and earlier requests are cancelled. Global creation offers only catalogs the user can edit or manage, then uses the same server commands and opens the new document.

## Listing and search

`GET /api/v1/processes`: literal search, catalog, category, status, personal favourites, owner and changes over seven days. Server paging: page 1–10000, limit 1–50 (24 by default), ordered by updatedAt then id. `rust/modules/catalog/repository.rs` checks the selected catalog or computes the authorized list on each request, then applies organization, authorized catalogs and RLS. Categories are returned only for an explicit accessible catalog, up to 500. Home counters follow the same rights.

Process projections expose `version`; PUT requires it and refuses conflicts atomically. `GET /catalogs/search` filters authorizations before totals and paging. The full index used by the dashboard and the pickers stays capped at 1000.

## Translations

With [content languages](organization.md#content-languages) on, a diagram carries `translations` (name and description by language). A request with `X-Scalengi-Content-Language` gets the name and description in that language, and the entered ones in `reference`. A search looks in every offered language. Sending `translations` while the option is off answers `409 CONTENT_LANGUAGES_OFF`; leaving it out keeps the stored ones.

## Access

`process_access.rs` carries access, context, directory, grants and import receipts behind the public Catalog facade. `process_permissions` and `process_imports` use tenant columns, composite foreign keys and forced RLS. Rights are given per catalog, category and diagram on four levels (View, Create, Edit, Manage). Details, lists, search and counters filter diagrams before totals and LIMIT; a category without its own access stays hidden unless it holds an accessible diagram.

## Inventories of a catalog

`inventory_scopes.rs` holds the allowed inventories of a catalog, each whole or narrowed to a shared list view, and the ones its members may list ([ADR 0051](../adr/0051-inventory-browse-mode-and-catalog-scopes.md)). `inventory_scope` gives Documents the scope to apply to link search and to visible links; the Inventory module turns the view into a condition. Routes: `GET /catalogs/{id}/inventory-scopes` and `/inventory-objects`.

## Versions

`manage_process` exposes the management capability to Documents. Business statuses are not approval statuses. A diagram with version copies cannot be deleted (foreign key, `RESOURCE_IN_USE`); it can still be archived.

## Hierarchy

`placement` (a parent in the same catalog, five levels, no cycle, branch in the parent's category; deleting a parent moves its children up) and `category_order` in `modules/catalog/repository.rs`. Routes `PUT …/processes/{child}/placement`, `PUT …/category-order` and `PUT …/processes/{child}/position`. Projections expose `parentId`, `childrenTitle`, `levelLabels`, `position` and, in search, `parentName` filtered by read right. The level is the depth and is never stored; the number shown with `catalogs.show_numbering` is computed by the web app from `position`.

`reorder` locks siblings by identifier, counts the index among readable siblings, leaves unreadable siblings in place and records `process.position.saved`. A new diagram, a category change of a root diagram or a new placement puts it last among its siblings.

Hierarchy import (`POST …/hierarchy/import`, handler in `application/handlers/documents.rs`) chains `catalog::category`, `catalog::process` with `parentId` and `documents::import_new` inside the request transaction, with no SQL of its own: rights, quotas, depth, composite foreign keys and Modeling validation are those of a manual creation. One refused node cancels everything; a `process_imports` receipt (request, fingerprint) makes it idempotent. Nodes with `existingId` are reused without writing. The web app reads the spreadsheet, matches names and decodes files. "Open to level N" is a display state with no contract.
