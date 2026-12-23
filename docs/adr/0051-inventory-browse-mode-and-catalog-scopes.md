# ADR 0051 — Browse mode of an inventory and catalog scopes

- **Status**: accepted
- **Date**: 2026-12-22

## Context

An inventory was either open to everyone who may browse inventories (`inventory.browse`) or restricted to chosen people (row-level security, `restricted`). Neither fits a large repository used as a reference: people must read the name of an application on a diagram step without being given the whole list of applications.

ADR 0039 already separates the two for a role: `inventory.read` gives linked objects, `inventory.browse` gives the Inventories area. The same separation was missing for one inventory.

A catalog could allow some inventories (`catalogs.inventory_ids`, ADR 0039), but always whole. A catalog about the business needs the business applications only, and its members should be able to look those up without the Inventories area.

## Decision

- **Three choices per inventory**: by access role (default, unchanged), *links only*, restricted. *Links only* is a column, `inventory_definitions.links_only`, exclusive with `restricted` (constraint, migration 015). A restricted inventory stays the way to hide an inventory everywhere, links included.
- **What links only closes.** For anyone but an owner or an administrator, the object list and its queries, the list views, bulk changes, and saving or deleting an object answer `404 NOT_FOUND`, whatever the rights of the access role. The export leaves out the inventory, its objects and the references to them, and an import into it is refused.
- **What stays open** with `inventory.read`: the definition (it describes the fields of a linked object), one object reached from a link with its occurrences, its name on diagrams and in the relations of other objects, and the object picker of a diagram for the people who edit it.
- **Where it is checked.** Once, in `handlers::admit`, before the use case, next to the role ceiling. It is not a row policy: the rows must stay readable for link labels.
- **Who sets it**: an owner or an administrator. Someone who configures inventories (`inventory.configure`) keeps the two other choices and cannot enter or leave this one.
- An API client that does not know `linksOnly` does not change it.

## Catalog scopes

- **A scope refines an allowed inventory.** `catalogs.inventory_ids` stays the list of allowed inventories (NULL = all). `catalog_inventory_scopes` (migration 016) adds, per catalog and inventory, an optional shared list view and a *browsable* flag. An allowed inventory without a row is whole and not listed.
- **The filter is a list view**, not a second filter language. It must belong to that inventory and be shared with the organization, else `409 INVENTORY_SCOPE_UNAVAILABLE`. Only its filters count; its columns and its sort do not. Changing the view changes the scope of every catalog that uses it.
- **A broken scope lets nothing through.** If the view no longer fits the inventory (a filtered attribute was deleted or changed type), no object passes. It never falls back to the whole inventory.
- **A view in use is protected**: deleting it or making it private answers `409 LIST_VIEW_IN_USE`. There is no foreign key, so that a view lost by another path leaves a broken scope, which is closed, rather than an open one.
- **What a scope covers**: the object picker of the diagrams, saving a link (`403 LINK_TARGET_UNAVAILABLE`), and the links shown on elements. A link that falls out of scope is hidden but stays stored; it is kept when the visible links of the element are saved, and shows again if the object comes back in scope.
- **Browsable**: the people who can read the catalog, or one of its categories, get a read-only list of the objects in scope (`GET /catalogs/{id}/inventory-scopes` and `/inventory-objects`). They need `inventory.read`, not `inventory.browse`. A person who only holds one shared diagram does not get the list. Row-level security of a *restricted* inventory still applies.
- **Browsable and links only**: listing a *links only* inventory in a catalog, or widening such a scope, takes an owner or an administrator (`403 ADMIN_ROLE_REQUIRED`). When an inventory becomes *links only*, its browsable flags are turned off.
- **API**: `inventoryScopes` is optional when a catalog is saved and wins over `inventoryIds`. A client that sends only `inventoryIds` adds or removes inventories and keeps the scope of those that stay.
- **The picker is for editors.** `link-targets` on inventories now requires the right to edit the diagram, so that a reader cannot use it to list an inventory.

## Limits

- *Links only* is not a secrecy boundary: someone who holds the identifier of an object can read that object, as with `inventory.read` alone. Use *restricted* for confidential inventories.
- Someone who edits another inventory cannot search a *links only* inventory to fill a relation. Relations already stored are shown and kept.

## Rollback

The previous Core ignores the column: a *links only* inventory is open again by access role until the upgrade is applied again. It also ignores `catalog_inventory_scopes`: a narrowed inventory is whole again in its catalog, and out-of-scope links show. Nothing is lost in the table.
