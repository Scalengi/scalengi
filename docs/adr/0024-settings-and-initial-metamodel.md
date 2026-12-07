# ADR 0024 — Grouped administration and initial metamodel

16 October 2026. Requested by the owner: tabbed settings, a metamodel visualized in the application, and an initial model based on a public twelve-type enterprise architecture metamodel structure.

## Decision

Organization settings group General, Catalogs, Metamodel, Users and Roles/functions. Day-to-day navigation keeps Processes, Inventories, Variables and Reports. Access roles and business functions remain two different concepts; no additional role and no implicit right.

Inventory remains the owner of definitions, attributes and relations. Views represents the full authorized metamodel, including types without objects and incoming relations. No second schema storage and no new package. The Core exposes a versioned initial model and its atomic installation. Creating an organization installs this model by default in the same transaction; an explicit API option `metamodel: empty` allows, for example, a migration or import without the initial model. The actor's role is reread from the new membership, never built by the frontend.

Existing organizations keep their definitions. An administrator can add the model after viewing it: no write on read and no overwrite. Stable IDs, installation under the exclusive organization lock; a new call has no effect if the twelve IDs are present. A partial installation or conflicting names are refused, and everything is rolled back on error. Deleting all types later and reinstalling is an explicit action.

## Reference and adaptation

Twelve types from a publicly documented enterprise architecture metamodel, with documented business attributes and relations; Scalengi labels and descriptions in French, with no copy of another tool's code, interface or texts. The initial model is adapted to the published Inventory primitives: text, long text, number, boolean and single or multiple relations. Assessments and dates are explicit text fields; no fake lifecycle engine, conditional subtypes, computed aggregates or edge attributes are announced. Identity, version and technical date fields remain those of Scalengi objects.

## Security and exit criteria

Existing sessions, Origin/CSRF, admin rights, organization scope and RLS; no runtime DDL or elevation. Creation and import are fully transactional, with existing quotas and audit. No fictitious company records are added in production. The checks of the five existing components remain mandatory. Check refusal for members and foreign organizations, concurrency and retry, non-destructive conflicts, restore, export and import, representation of the twelve types without objects, navigation of old links, and light/dark/mobile recipes.
