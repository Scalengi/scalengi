# Organization and settings

Backend entry: `rust/modules/organization/public.rs`; UI: `features/settings/public.tsx`. Functions (positions in the organization chart, used for responsibilities) and their assignments stay separate from access roles ([ADR 0032](../adr/0032-access-roles-and-rights.md), [ADR 0039](../adr/0039-fine-grained-administration-rights.md)).

## Members and functions

Routes: organizations (creation), organization (name), members (memberships), roles (functions), preferences (display profile). The tenant is checked in `authorization::scoped`, and every mutation is audited in the same transaction. Nobody can grant more than they hold; the last owner is kept; removing a member who owns resources is refused, and members can be deactivated instead.

The member list is reserved to administration. Adding by e-mail targets an account that already exists on the instance, with no identity merge.

`GET /members/search` and `/roles/search`: literal search, page 1–10000, limit 1–50, total, ordered by name then id. A function may carry up to five aliases (`business_roles.aliases`, migration 010): `/roles/search` and the responsibility pickers find it by any of them, an alias may be neither the name nor an alias of another function (`409 ROLE_ALIAS_TAKEN`), a save without `aliases` keeps them, and the RACI matrix shows the first one (`alias` on each assignment). Member and function mutations stay exclusive with commands in progress: no revocation is bypassed by paging or a cache.

## Display preferences

Theme system/light/dark, colour zinc/red/orange/green/blue/yellow/violet, a personal `showMinimap` (default false), `catalogView` (cards or list), `motion` (full, system or reduced; default full) and `locale` (`organization` or a language). `PUT /preferences` targets only the session's account, with no user or organization ID in the body; an omitted field keeps the stored choice. The density field is still accepted from older clients and no longer changes the interface.

## Settings

A single Settings entry: General, Catalogs, Metamodel, Users, Access roles and functions, and the other administration tabs, each shown according to the permissions of the access role. My account keeps its own window.

`POST /organizations` takes `organizationCreateInput`, default `metamodel: enterprise`, with an explicit `empty` option for imports. The application creates the organization and membership, then reads the actor again in the transaction before calling Inventory; everything fails together if the model cannot be installed. `demo: true` (default `false`) also installs the demonstration data of `application/demo.rs` in the same transaction. `PUT /organization` keeps `organizationInput` (name only). Nothing is initialized on read.

## Optional modules

`GET /workspace` returns `organizations[].modules`, with `inventory` and `feedback` (a separately distributed extension uses its own identifier). Modeling is always on. `PUT /organization/modules` takes `{module, enabled}` and returns the full configuration after commit, under session, Origin and CSRF checks and the right permission. Exclusive organization write, audit `module.<key>.enabled|disabled`. No data is deleted. A disabled module's operations answer 403 `MODULE_DISABLED`. [ADR 0029](../adr/0029-optional-modules-per-organization.md).

## Modeling guidance

`GET /organization/modeling-guidance` returns, per library, whether modeling rules are enforced; `PUT` is reserved to administrators, under the exclusive organization lock, and audited. Guidance is off by default (free mode). The server reads the setting again for each commit under the lock; it has no effect on rights, document structure or other libraries. BPMN XML export stays normative.

## Responsibility mode

`PUT /organization/responsibility-mode` chooses whether RACI assignments name functions, users or both.

## Languages

`GET /workspace` exposes for each organization `languages: {available, default}` (shipped languages: `fr`, `en`, `es`). `PUT /organization/languages` takes the same closed contract, reserved to administrators, under the exclusive lock; audit `organization.languages.updated`. Rust checks uniqueness and that the default is among the available languages; SQL constraints enforce it too. Default: all shipped languages. No text is translated on the server: error codes stay stable. [ADR 0033](../adr/0033-multilingual-interface.md).

## Content languages

`contentLanguages: {enabled, reference, languages}` in `GET /workspace`; `PUT /organization/content-languages` takes the same closed contract with `org.settings`; audit `organization.content-languages.updated`. Off by default. `reference` is the language of the texts already entered and never one of `languages`. Turning the option off or removing a language keeps the stored translations. [ADR 0057](../adr/0057-multilingual-content.md).

## Branding

`PUT /organization/branding` sets the instance name, icon and logo shown in the interface and on the public page.
