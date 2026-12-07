# Inventory — public contract

[ADR 0019](../adr/0019-control-and-report-modules.md), [ADR 0034](../adr/0034-inventory-and-views-in-the-core.md), [ADR 0040](../adr/0040-inventory-attribute-fields.md).

Rust entry `services/core-api/rust/modules/inventory/public.rs`, contracts `packages/contracts/src/inventory.ts`, web entry `apps/web/src/features/inventory/public.tsx`. Inventory is always compiled, in every edition, and can be turned on per organization; its contracts are exported by `@scalengi/contracts`. PostgreSQL is the shared authority.

## Use cases

Lists and definitions; versioned creation, editing and deletion of types and objects; paged search; single and multiple relations; atomic import and YAML/JSON export. Rights follow the `inventory.*` permissions of the access role, and access can be restricted per inventory (row-level security).

Tables: `inventory_definitions`, `inventory_objects`, `inventory_relation_types`, `inventory_relations`, with composite foreign keys per organization and forced RLS. A structure change that existing objects do not fit is refused; deleting a target in use is refused; import accepts only new UUIDs and never overwrites. Limits: 250 inventories, 100 attributes per definition, 10,000 objects per organization, 5 MB per request or import. Search is filtered before totals and LIMIT.

Elements of a diagram can be linked to inventory objects; the occurrences route lists where an object appears.

## Initial metamodel

`inventory::public::{preset,install_preset}`: a versioned model compiled from `config/metamodels/enterprise-v4.json`. GET/POST `/inventory/metamodel/default`, for users with `inventory.configure`; public contract entry `metamodelPreset`, strict empty command `metamodelInstallInput`. GET has no effect. POST runs under the exclusive organization lock, in one transaction with quotas, audit and existing relations. When all twelve IDs exist, the current result is returned without overwriting; a partial install or a name conflict returns 409.

Twelve types, **165 fields and 40 relations**, four groups (layers). Objects start empty; the schema is really stored and editable. An organization's types are not a global platform configuration.

Structures are edited and the repository is transferred in Settings; the inventory page keeps the objects and a shortcut to the metamodel.

## Lists, layers and fields

Object list: `features/inventory/InventoryList.tsx` on the generic table `shared/data-table`. Search, filters and sorting use `POST /inventories/{id}/objects/query`, saved views `…/list-views`, bulk actions `…/objects/bulk`. The list state lives in the URL.

Metamodel layers belong to each organization, in `inventory_layers` (RLS), with `inventory_definitions.layer_id` and an overall version on the organization. `GET /inventory/layers` (`inventory.read`); create, rename, reorder, delete and assign a type under `inventory.configure` and the exclusive organization lock (`/inventory/layers`, `/inventory/layers/{id}`, `/inventories/{id}/layer`). The portable format carries `layers` (optional).

Attribute types include `date` (`YYYY-MM-DD`), `url` (`http(s)://` only) and `choice` (options `{id, label}`, single or multiple, the value being the option ID), validated by the Core; named, ordered attribute groups (`attribute_groups`, 20 at most) are referenced by `groupId`. The object sheet uses the typed fields of `apps/web/src/shared/fields`.

An inventory can be synchronized from an OData source on a schedule ([ADR 0038](../adr/0038-odata-feed-inventory-source.md)).
