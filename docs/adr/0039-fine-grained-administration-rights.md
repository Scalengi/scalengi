# ADR 0039 — Fine-grained administration rights

5 December 2026. Status: accepted, requested by the owner. Completes [ADR 0032](0032-access-roles-and-rights.md).

## Context

The Administration family had only three rights (`org.settings`, `members.manage`, `roles.manage`). The owner wants to be able to compose a lighter administrator: tool settings, metamodel, users, roles, functions, audit log and authentication, each separately.

## Decision

**Catalog.** Five keys are added to `corePermissions` (contract) and to `CORE_PERMISSIONS` (Core); a test keeps both lists identical.

| Right | Covers | Replaces |
| --- | --- | --- |
| `org.settings` | Tool settings: general, branding, modeling guidance, responsibilities, modules | unchanged |
| `catalog.configure` | Configuration of authorized catalogs | unchanged |
| `metamodel.manage` | Types, relations, layers, initial model, repository import | the metamodel part of `inventory.configure` |
| `odata.manage` | OData source feeding an inventory (configure, discover, preview, remove) | the source part of `inventory.configure` |
| `members.manage` | Users, assignment of roles and functions | unchanged |
| `roles.manage` | Access roles only | loses business functions |
| `functions.manage` | Business functions (creation, hierarchy, deletion) | the functions part of `roles.manage` |
| `audit.read` | Audit log: viewing, export, displayed retention period | `admin()` |
| `auth.manage` | Members' sign-in mode (password, SSO, chosen password) | added next to `members.manage` |
| `updates.read` | Updates | unchanged |

`inventory.configure` keeps access to restricted inventories and the sharing of list views. Personal OData tokens keep their rule: anyone who reads processes manages their own.

**Checks.** Each right is enforced by the operation's ceiling (`ceiling`) and repeated in the use case. Display flags follow: `canEdit` for types and layers comes from `metamodel.manage`, `manageable` for a source from `odata.manage`.

**What stays with system administrators.** Changing the audit log retention erases events for good: it stays reserved to the Administrator role (`admin()`); `audit.read` only reads. Appointing an administrator or an owner still requires being an owner.

**Authentication and instance administration.** [ADR 0035](0035-identity-administration-sso.md) stands in full: no organization permission gives identity administration. SSO configuration and the OIDC provider are global to the installation, and therefore shared by all organizations; they stay guarded by the identity service's administrator role alone, which is not changed. `auth.manage` is an organization ceiling: changing a member's sign-in mode requires `members.manage`, `auth.manage` **and** instance administration (checked by the identity service with the caller's session). The Core checks `auth.manage` before any call to the identity service. Without `auth.manage`, the Users page opens and offers no mode change (`canManage: false`). An organization right can therefore never raise someone to instance administrator.

**Migration 048.** Additive and lossless:
- `inventory.configure` → `metamodel.manage` and `odata.manage`;
- `roles.manage` → `functions.manage`;
- `members.manage` → `auth.manage` (a member who is an instance administrator and could change sign-in modes still can; without instance administration, `auth.manage` gives nothing more);
- `audit.read` is granted to nobody: the log was reserved to system administrators, who implicitly hold every right.

`org.settings` receives neither `metamodel.manage` nor `odata.manage`: it opened neither. The Member and Viewer defaults are unchanged.

**Interface.** The access-role matrix shows these rights in the Administration family, with no other change. Levels: Read = `audit.read`; Edit = tool settings (`org.settings`, `metamodel.manage`, `odata.manage`) and the log; Manage = everything. Any other combination stays possible right by right ("Custom"). `useCan`, `useCanAny`, `toolSettingsPermissions` and `administrationPermissions` (`shared/access.tsx`) show or hide pages; the server remains the authority.

**Addendum — `catalog.import` (migration 049).** Importing into a catalog (a diagram from a file, a hierarchy from a spreadsheet) becomes a right of the Catalog family, the ceiling of the `ImportProcess` and `ImportHierarchy` operations. The catalog level (creation) is still required as well; creating a diagram by hand does not depend on it. Migration 049 copies `catalog.import` from `catalog.create_process`, role by role, and adds it to the default Member role (`scalengi_default_permissions`): nobody loses import. In the matrix it belongs to the Edit and Manage levels of the Catalog family. Rollback: an earlier Core ignores the key and requires only the catalog level.

**Addendum — `inventory.browse` and inventories per catalog (migration 050).**
- *Hiding inventories from a role.* `inventory.read` now gives only the inventory objects linked in diagrams: link labels, the diagram's object picker (`link-scopes`, `link-targets`), an object's detail and occurrences, and the inventory types (`GET /inventories`, layers) that describe its fields. The Inventories section (object lists and queries, list views, access, source, repository export) requires the new key `inventory.browse`, the ceiling of those operations, in addition to `inventory.read`. The Web hides the "Inventories" entry and its page without `inventory.browse`. In the matrix, the Repository family gains a "Linked objects" level (`inventory.read` alone) before Read (`inventory.read` + `inventory.browse`). Migration 050 copies `inventory.browse` from `inventory.read`, role by role, and adds it to the default Member and Viewer roles: nobody loses the section. Per-inventory access (migration 036, RLS) still applies underneath.
- *A catalog's inventories.* `catalogs.inventory_ids` (NULL = all, the default) lists the inventories that the catalog's diagrams can link and show. Set in the "Inventories" tab of the catalog settings (catalog Manage level), sent optionally in `PUT /catalogs/{id}` (absent `inventoryIds` = unchanged). The object picker offers only these inventories; saving a link to another inventory is refused (`403 LINK_TARGET_UNAVAILABLE`). Existing links to an excluded inventory are neither shown nor counted as hidden; they stay stored, are preserved when the element's visible links are saved, and reappear if the catalog authorizes the inventory again. Version restores do not depend on this setting.
- [ADR 0051](0051-inventory-browse-mode-and-catalog-scopes.md) refines both: a "links only" inventory, and a catalog that keeps only part of an inventory.
- Rollback: an earlier Core ignores `inventory.browse` (unknown key, no effect) and the `inventory_ids` column; `inventory.read` gets the whole section back.

## Threats addressed

- **Escalation**: ADR 0032's delegation without escalation applies to the new keys (a role can only be given what one holds).
- **Audit log leak**: it names every member and resource; `audit.read` is never granted by default or by the migration.
- **Installation identity**: no organization key touches the global SSO configuration or the instance role.
- **Loss of access**: the migration copies the new rights from the old ones, role by role; the system Administrator keeps everything without a stored row.

## Consequences

- Rollback: an earlier Core ignores the new stored keys (unknown rights have no effect); `inventory.configure` and `roles.manage` get their former scope back.
- The settings navigation ("Tool settings" / "Administration") is built on these keys.
