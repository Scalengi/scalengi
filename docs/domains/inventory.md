# Inventory — public contract

[ADR 0019](../adr/0019-control-and-report-modules.md), [ADR 0034](../adr/0034-inventory-and-views-in-the-core.md), [ADR 0040](../adr/0040-inventory-attribute-fields.md), [ADR 0055](../adr/0055-two-way-relations-of-the-metamodel.md).

Rust entry `services/core-api/rust/modules/inventory/public.rs`, contracts `packages/contracts/src/inventory.ts`, web entry `apps/web/src/features/inventory/public.tsx`. Inventory is always compiled, in every edition, and can be turned on per organization; its contracts are exported by `@scalengi/contracts`. PostgreSQL is the shared authority.

## Use cases

Lists and definitions; versioned creation, editing and deletion of types and objects; paged search; relations read in both directions; atomic import and YAML/JSON export. Rights follow the `inventory.*` permissions of the access role, and access can be restricted per inventory (row-level security). An inventory can also be "links only": its objects show where they are linked, and only administrators open its list; a catalog can keep only the objects of a shared list view and list them for its members ([ADR 0051](../adr/0051-inventory-browse-mode-and-catalog-scopes.md)).

Tables: `inventory_definitions`, `inventory_objects`, `inventory_relation_types`, `inventory_relations`, with composite foreign keys per organization and forced RLS. A structure change that existing objects do not fit is refused; deleting a target in use is refused; import accepts only new UUIDs and never overwrites. Limits: 250 inventories, 100 attributes per definition, 10,000 objects per organization, 5 MB per request or import. Search is filtered before totals and LIMIT.

Elements of a diagram can be linked to inventory objects; the occurrences route lists where an object appears.

## Relations

A relation belongs to the metamodel, not to one of its types: `inventory_relation_types` holds its two types, a text per direction, and its rules; `inventory_relations` holds each link once ([ADR 0055](../adr/0055-two-way-relations-of-the-metamodel.md)). `relations.rs` keeps the types and checks a rule against the stored links, `links.rs` keeps the links and reads them from either end.

| Route | Use |
| --- | --- |
| `GET /inventory/relations`, `PUT` and `DELETE /inventory/relations/{id}` | The relations of the metamodel, with their number of links for the people who configure it |
| `POST /inventory/relations/{id}/check` | The objects that a change of rules would refuse |
| `GET /inventories/{id}/relations` | The sentences a new object of the type will offer |
| `GET` and `POST /inventories/{id}/objects/{child}/links` | The links of one object, in both directions; additions and removals |

Definitions and object values still show relations as attributes, for lists, filters and API clients; only the routes above change them. The web entry points are `RelationPanel.tsx`, `ObjectRelations.tsx` and `model/relations.ts`.

## Translations

With [content languages](organization.md#content-languages) on, an object carries `translations`: its `text` and `long_text` attributes by language, then by key. `values` always are the reference. With `X-Scalengi-Content-Language`, sorting, filters and the titles of linked objects follow that language; a search looks in every one. The export holds the translations and the import takes them back. [ADR 0057](../adr/0057-multilingual-content.md).

## Initial metamodel

`inventory::public::{preset,install_preset}`: a versioned model compiled from `config/metamodels/enterprise-v4.json`. GET/POST `/inventory/metamodel/default`, for users with `inventory.configure`; public contract entry `metamodelPreset`, strict empty command `metamodelInstallInput`. GET has no effect. POST runs under the exclusive organization lock, in one transaction with quotas, audit and existing relations. When all twelve IDs exist, the current result is returned without overwriting; a partial install or a name conflict returns 409.

Twelve types, **165 fields and 40 relations**, four groups (layers). Objects start empty; the schema is really stored and editable. An organization's types are not a global platform configuration.

Structures are edited and the repository is transferred in Settings; the inventory page keeps the objects and a shortcut to the metamodel.

## Lists, layers and fields

Object list: `features/inventory/InventoryList.tsx` on the generic table `shared/data-table`. Search, filters and sorting use `POST /inventories/{id}/objects/query`, saved views `…/list-views`, bulk actions `…/objects/bulk`. The list state lives in the URL.

Metamodel layers belong to each organization, in `inventory_layers` (RLS), with `inventory_definitions.layer_id` and an overall version on the organization. `GET /inventory/layers` (`inventory.read`); create, rename, reorder, delete and assign a type under `inventory.configure` and the exclusive organization lock (`/inventory/layers`, `/inventory/layers/{id}`, `/inventories/{id}/layer`). The portable format carries `layers` (optional).

Attribute types include `date` (`YYYY-MM-DD`), `url` (`http(s)://` only) and `choice` (options `{id, label}`, single or multiple, the value being the option ID), validated by the Core; named, ordered attribute groups (`attribute_groups`, 20 at most) are referenced by `groupId`. The object sheet uses the typed fields of `apps/web/src/shared/fields`.

An inventory can be synchronized from an OData source on a schedule ([ADR 0038](../adr/0038-odata-feed-inventory-source.md)).
