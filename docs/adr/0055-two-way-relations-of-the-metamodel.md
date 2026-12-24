# ADR 0055 — Relations of the metamodel, read in both directions

- **Status**: accepted
- **Date**: 2026-12-22

## Context

A relation was an attribute of its source type: "Applications" had a field "IT components". It had one text, one cardinality, and was edited in the middle of the fields. From the component, nothing said which applications use it, except on the map. The link itself was stored twice: in the values of the source object, and in `inventory_relations`.

People read a relation from both ends ("an application uses a component", "a component is used by an application"), and a metamodel that must one day describe an ontology needs relations that exist on their own.

## Decision

- **A relation is an object of the metamodel.** `inventory_relation_types` holds its two types, a text per direction, a description, how many links each side takes, whether each side needs one, and for a relation between objects of one type, whether it reads the same both ways (*symmetric*) and whether it forbids loops (*acyclic*). It keeps the identifier and the key of the attribute it was (migration 020).
- **Both texts are required** when a relation is written, unless it is symmetric. Only a relation that comes from an upgrade or an earlier file may lack its opposite text; the screens show it as *to complete*.
- **A link is stored once**, in `inventory_relations`, from source to target. The opposite direction is a way of reading it, never a second row. A symmetric relation keeps one order per pair.
- **Changes to links are additions and removals**, not a new list: two people working from each side do not overwrite one another. The rules are checked under the exclusive organization lock, on what is left after the change.
- **A rule that existing links break is refused**, and `POST /inventory/relations/{id}/check` names the objects. Links are never dropped to fit a rule. The two types of a relation in use do not change, and a relation in use is not deleted.
- **A missing link on the target side is shown, never blocking**: saving a component cannot depend on an application its editor may not write.

## Rights

- Managing a relation takes `metamodel.manage` ([ADR 0039](0039-fine-grained-administration-rights.md)), write access to its source type and read access to its target type.
- Changing a link, from either end, takes `inventory.edit`, write access to the source type and read access to the target type.
- A relation and its links are visible only to someone who may read both types (row-level security). It is absent otherwise, not greyed out: a value sent under the key of a hidden relation is refused as unknown.
- An attribute cannot take the key of a relation, hidden ones included.
- As in [ADR 0051](0051-inventory-browse-mode-and-catalog-scopes.md), the relations of an object show the names of linked objects of a *links only* inventory, now from both sides.

## Routes and compatibility

New routes: `/inventory/relations`, `/inventory/relations/{id}`, `/inventory/relations/{id}/check`, `/inventories/{id}/relations`, `/inventories/{id}/objects/{child}/links`.

- **Reading is unchanged**: a definition still lists its relations as attributes of type `relation`, after the others, and the values of an object still carry the identifiers under the same key. Lists, filters, saved views, OData feeds and API clients keep working. The label of a relation with both texts now includes its target ("uses Components").
- **Writing links through the values still works.**
- **Changing a relation through the type is refused** (`409 INVENTORY_RELATION_ROUTE`): that route knows neither the opposite text nor the rules, and would erase them. A new type may still arrive with its relations.
- The portable file moves to `schemaVersion: 2`, with a `relations` list. Version 1 files are still imported.

## Inventories fed by OData

[ADR 0038](0038-odata-feed-inventory-source.md) removed the relations of an inventory when a feed was connected. A relation is no longer an attribute, so the feed leaves it alone: relations can be added to a fed inventory, its links can be edited while its attributes stay read-only, and both survive a run for the objects that stay.

## Migration

Migration 020 first compares the two copies of every link. If they differ, it stops, names the objects and changes nothing. Relations of the starter model that nobody renamed receive their two texts, in the language they were installed in; the others keep theirs and are *to complete*. The migration writes no audit event: an event needs an account, and nobody acted.

## Limits

- A link carries no attribute of its own (date, comment).
- No inheritance between types and no RDF or OWL export: the structure allows them, nothing uses it yet.
- The texts of a relation exist in one language, like the names of the types.

## Rollback

The previous Core does not know this schema and refuses to start on it. Going back means restoring the backup taken before the upgrade.
