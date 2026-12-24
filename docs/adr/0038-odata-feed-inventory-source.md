# ADR 0038 — The OData feed drives its inventory

4 December 2026. Status: accepted, requested by the owner. Replaces the rule "chosen mapping, objects never deleted". Refined by [ADR 0055](0055-two-way-relations-of-the-metamodel.md): the relations of a fed inventory are now kept.

## Context

The first OData integration linked a feed to an existing inventory: the administrator chose, for each attribute, the property that feeds it; the inventory kept its own attributes and objects next to the feed's, and vanished objects were marked "missing" without being deleted. The owner wants the opposite: when a feed is connected, **its structure replaces the inventory's attributes and its rows replace the items**, so that the inventory mirrors the feed.

## Decision

1. **Derived structure.** On every run (the first follows the saving of the source immediately), the Core rereads `$metadata`, finds the entity set and derives the attributes:
   - types: `Edm.String`, `Edm.Guid`, dates, times and durations → text; integers, `Edm.Decimal`, `Edm.Double`, `Edm.Single` → number; `Edm.Boolean` → boolean; collections, complex types, navigations, binaries and geographic types are ignored;
   - attribute key: the property name reduced to `[A-Za-z][A-Za-z0-9_]{0,63}`, made unique; label: the property name;
   - order: the title first (property `title`, otherwise `Name`/`Label`/`Title`/`Nom`/`Libellé`/`Description`, otherwise the first text property, otherwise the key), then the key (the only required attribute), then the others in declared order, 100 at most;
   - attribute identifiers are kept by key from one run to the next: columns, filters and saved views survive a refresh.
     The stored mapping (`inventory_sources.mapping`) becomes the result of this derivation; it is no longer entered (the contract refuses `mapping` as input).
2. **Exact items.** A successful run leaves exactly the feed's rows, with the feed's values only (empty fields are omitted). An item's identity — and therefore its links from diagram elements (`modeling_process_links`, cascade) — is kept when its source key matches, or, for an item entered by hand before the connection, when its title (ignoring case and edge spaces) matches the row's title. Other items are deleted, with their diagram links; references that other inventories held to them are removed from their values, as a manual deletion would do. The inventory's own relations disappear with its old attributes (a feed brings no relation).
3. **Atomicity.** The network read happens outside the transaction, then a single transaction on behalf of the member: structure, deletions, creations, updates, mapping and audit (`inventory.source.synced` with `created`, `updated`, `removed`, `structure`). Any invalid row, duplicate key, unusable structure (`ODATA_ENTITY_SET_MISSING`, `ODATA_KEY_UNSUPPORTED`) or exceeded capacity cancels everything; the inventory stays as it was. A run never empties or halves an inventory by surprise: no row at all is refused (`ODATA_FEED_EMPTY`), and so is a run that would delete at least three fed items and more than one in five of them (`ODATA_FEED_SHRUNK`), since a truncated answer looks the same and deleted diagram links do not come back. Somebody who manages the source can confirm that last refusal; the confirmation covers as many deletions as were shown, for the next run only. Pointing the source at another service, entity set or key is confirmed on screen beforehand, so its first run is not held back.
4. **Read-only.** While a source exists, the definition returns `fed: true`; the Core refuses creating, modifying, deleting and bulk actions on items, as well as a change of attributes (`409 INVENTORY_SOURCE_LOCKED`). Name, description, icon and colour stay editable. Deleting the source makes the inventory editable again, with the attributes and items of the last state.
5. **Confirmation.** Before connecting (or pointing to another service, entity set or key), the interface shows what will be replaced: the number of attributes, of items, and of items linked to diagrams (`impact` in the source response), with the link-preservation rule.

No migration: the columns are enough (a run's `missing` now counts the deleted items; `inventory_source_objects.missing` stays `false`).

## Consequences

- Sources already configured switch to the new behaviour at their next run: attributes entered by hand outside the feed, and their values, disappear. Demonstration and preview instances have none outside the recipes.
- A scheduled run can delete items linked to diagrams when the feed removes them: that is what "the inventory mirrors the feed" means. The history of process versions keeps its copies of the links.
- A reference held by a restricted inventory that the member running the sync cannot see cannot be removed: the deletion fails and the run is recorded as failed, without writing anything.
- Rights unchanged: configuring requires `inventory.configure` and write access to the inventory (RLS of migration 036); a run re-evaluates `inventory.edit` and write access on behalf of the member.
