# ADR 0041 — Rights per catalog category

5 December 2026. Status: accepted, requested by the owner.

## Context

A catalog's rights (ADR 0032) apply to the whole catalog: view, create diagrams, manage. A diagram can also be shared on its own. The owner wants to hand part of a catalog to a function (for example management processes to the leadership team, support processes to their owners) without opening the rest to them, and without creating one catalog per team. The category is a catalog's visible row; it is the right granularity.

## Decision

**Model.** Migration 053: table `category_permissions` (organization, category, person **or** function, level `view` or `edit`), modelled on `process_permissions` (migration 006): composite foreign keys per organization with cascading deletion (category, membership, function), a single row per person or function and per category, RLS forced per organization, `SELECT/INSERT/UPDATE/DELETE` rights for the runtime role only. The function `scalengi_category_right(organization, category, person)` gives the best level (`edit` wins over `view`), directly or through one of the person's functions.

**Additive rule.** A catalog right covers all its categories; a category right adds to it, on that category only. To reserve a category to a function, give that function no catalog right, only the category right, and give the others only category rights on theirs. Entries without a category are covered only by catalog rights. Sub-entries follow their parent's category (already maintained by the Core), so a right covers the whole branch.

**Viewing.** `scalengi_can_read_process` (migration 006) is replaced by a version that adds the category right: every read already filtered by it (catalog detail, search, home indicators, a diagram's context, OData feed, collaboration) follows with no other change. The catalog appears in the list, read-only (`view`), as soon as one of its categories is granted, even an empty one. Only the granted categories are listed to someone with no catalog right; `scalengi_can_read_catalog` stays unchanged so the other categories are not shown.

**Editing.** An `edit` right on the category gives, on its entries, the same write right as an "edit" share of a diagram: modify the record and the diagram, create the diagram of an entry that has none. It also allows creating entries in that category (with or without a diagram, under an entry of the category) and importing a hierarchy into existing categories. Catalog management (settings, categories, levels, rights) stays at the "manage" level. Deleting an entry stays with the entry's owner and the catalog managers, unchanged.

**Access role ceiling.** As for catalog rights (ADR 0032, D4), the access role is a ceiling: creating through a category right requires `catalog.create_process`, editing requires `process.edit`, importing `catalog.import`. The catalog exposes `creatableCategoryIds`, the categories where the person can create, already capped.

**Moving.** Changing an entry's category, or placing it under a parent from another category, requires the write right on the entry (so on the source category, or at catalog level) and on the destination category. Importing a single diagram creates an entry without a category: it stays subject to the catalog's "create" level.

**Management and audit.** `POST /api/v1/catalogs/{id}/category-permissions` (category, person or function, level) and `DELETE /api/v1/catalogs/{id}/category-permissions/{child}`, reserved to the catalog managers; existing rights are listed in the catalog detail (`categoryPermissions`) for them only. Audit events `category.permission.saved` and `category.permission.removed` with the person or function, the level and the category.

## Consequences

- No change to domain boundaries: category rights live in the Catalogs domain, next to catalog and diagram rights.
- A person can see a catalog read-only without seeing all its categories; the interface offers creation only in the allowed categories and hides the single-diagram import.
- The rights of a diagram shared on its own stay valid and add up as well.
- Removing a category right removes it immediately: rights are re-evaluated on every request.

**1.0.1.** Lists (catalog detail, search, home indicators) filter with `scalengi_readable_processes(organization, actor)`, the same rule as `scalengi_can_read_process` computed once per query for the whole organization, instead of one call per row. Any change to the rule changes both functions; the integration tests compare them for every member and diagram.
