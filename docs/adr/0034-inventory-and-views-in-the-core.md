# ADR 0034 — Inventory and Views in the core product

17 November 2026. **Status: accepted on 17 November 2026.** Owner's request: Inventory and Views are no longer separate modules. They become part of the V1 base tool, with lighter code and a cleaner interface. Replaces the relevant passages of [ADR 0029](0029-optional-modules-per-organization.md), [ADR 0030](0030-open-core-and-compiled-extensions.md) and [ADR 0031](0031-distributed-extensions-and-bsl-license.md). Execution plan: Inventory and Views in the core.

> **30 November 2026**: Reports and Views are removed from V1. Only the feedback verbatim cloud and the metamodel map remain. See the removal notes; the original code is in the `archive/reports-views-v0` branch.

## Context

Measurements of 17 November 2026:

- **Backend.** Inventory and Views are already in `core-api`, but behind two Cargo features (`inventory`, `views`). They also have organization switches (`organizations.modules`) and `MODULE_DISABLED` refusals.
- **Web.** The pages are wrapped in the `WebExtension` contract. They depend on two packages built in other repositories and copied as `.tgz` files into `vendor/`:

  | Package | Source | Shipped bundle | License |
  | --- | --- | --- | --- |
  | Inventory package alpha.5 | 328 lines | 145 KB JS | MIT |
  | Views package alpha.6 | ~3,800 lines | 574 KB JS + 97 KB CSS | PolyForm Shield |

- **Embedded duplicates.** The packages contain reactflow 11 and d3, while Modeling uses `@xyflow/react` 12. They also embed `yaml`, an Excel reader and lucide 0.556 (the app uses 1.52). On top of that comes code specific to the standalone app: Excel import, sample data, full screen and toolbar.
- **Costly isolation.** There are `PackageMount`, `HostSlot` and a bridge of `--scalengi-views-*` variables, defined twice. Heights are computed from the window (`calc(100vh - 58px)`). `MetamodelView` remounts the renderer on every resize.
- **Languages.** View texts come from the package, in French or English only. Spanish is not covered.
- **Delivery.** Every fix goes through the other repository, a build, copying the `.tgz`, `SHA256SUMS`, then `pnpm install`.

## Decision

1. **The code moves into the Scalengi repository.**
   - Only what Scalengi uses is copied: the inventory model, YAML serialization and the view renderers.
   - It goes to `apps/web/src/features/inventory` and `apps/web/src/features/reports`.
   - The two `.tgz` packages and their entries in `vendor/` are removed.
   - The repatriated code takes the Core's license, which removes the PolyForm Shield problem. The owner holds the rights on both sides.
2. **Inventory and Views are always installed, and each organization can enable them or not.**
   - The `inventory` and `views` Cargo features disappear: every edition, the Core included, contains Inventory and Views. `feedback` no longer depends on the `views` feature.
   - The organization switches of [ADR 0029](0029-optional-modules-per-organization.md) **stay** in Settings → Modules (owner's clarification, 17 November 2026). `organizations.modules`, `PUT /api/v1/organization/modules`, the `403 MODULE_DISABLED` refusal and the "Module disabled" page are unchanged for these two modules.
   - `MODULE_NOT_INSTALLED` can no longer concern Inventory or Views.
   - Authorizations remain those of the roles: `inventory.read`, `inventory.edit`, `inventory.configure`, `reports.read`, `reports.manage`. They apply on top of the switch.
3. **Host pages.** Inventories and Reports use the components and tokens of `shared/ui`, with neither `PackageMount` nor `HostSlot` for their own screens. All their texts go through `t()`. They stay composed through the `WebExtension` contract (menu, pages, settings), now in both editions: that contract already carries the organization switch kept by point 2. Their contracts move into `@scalengi/contracts`. Feedback verbatims become a source contributed to Reports (`reportSources`).
4. **A single graph library.** The Views renderers move to `@xyflow/react` 12, already present with Modeling. No other dependency of the standalone packages is kept: no Excel, no `html-to-image`, no `fflate`. For `yaml`, see open point 3.
5. **Element lists.**
   - Lists are filtered, sorted and paginated by the API, rather than loaded in one block in the browser.
   - List views (columns, filters, sorting) can be saved and shared.
   - Details in the execution plan, part B.

## Consequences

- The Core edition (`build:core`, `--no-default-features`) now contains Inventory and Views. As in the full edition, each organization can disable them. Feedback, Cases and Telemetry remain optional compiled modules.
- The extension contract keeps its points for Telemetry: an overlay of values on the inventory page and on reports. These points are called by Core pages, no longer by an extension.
- The `scalengi-inventory` and `scalengi-view` repositories are no longer sources of Scalengi. Their future is an open point.
- The Inventories and Reports recipes and screenshots are redone.

## Points settled

The owner approved the following proposals on 17 November 2026.

1. **Standalone repositories.** `scalengi-inventory` and `scalengi-view` are archived after the repatriation, once their local changes are committed.
2. **V1 scope of the views.** Partition, IS metamodel, Verbatims and Collaborators. Urbanization and TOGAF tracking are not carried over. Saved reports of those types stay in the database.
3. **YAML import/export.** `yaml` is kept. It will be re-evaluated once the bundle has been measured.
4. **Table library.** TanStack Table + TanStack Virtual (headless, with no imposed styling).

## Implementation (17 November 2026)

- Sources taken from the published commits: `scalengi-views` `a558589` (alpha.6) and `Scalengi-inventory` `6625768` (alpha.5).
- The move to `@xyflow/react` 12 (point 4) is done from the first step. The Views renderers are host code that owns its own graphs. ADR 0026's rule "no React Flow import in the host" keeps protecting the Modeling canvas; these renderers are its only exception.
- The renderers stay mounted in a `PackageMount`, like the Modeling canvas, and `styles/views.css` stays limited to `@scope (.scalengi-views-surface)`. `scripts/check-styles.mjs` accepts this exception for that file only. A later step confirmed this choice: without this boundary, the host's element styles would apply to the views' own controls.
- Removed view types (D3) stay in the contract and the API. Saved recipes therefore stay valid, and the interface marks them as "View not available".
