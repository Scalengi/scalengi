# ADR 0032 — Access roles and rights per feature

13 November 2026. Owner's request: three default roles (Administrator, Member, Viewer) and, for each role, rights per feature grouped by family. Some actions are combined under a single right, others stay separate. Decisions D1 to D4 approved by the owner on 13 November 2026.

## Decision

**Two independent layers, re-evaluated on every request.**
- The **access role** says which kinds of action a person can take in the organization: it is a ceiling.
- **Resource rights** (`catalog_permissions`, `process_permissions`, ownership of catalogs and processes) say on what.
- Effect = role ∧ resource. **Business functions** (RACI, responsibilities) stay separate from access roles (matrix F07).

**Roles.** Table `access_roles`, with three system roles per organization (`system_key`: `admin`, `member`, `viewer`) and custom roles (`system_key` null). Table `access_role_permissions`, with one row per granted right. `memberships.access_role_id` designates a member's role.

- **D1 — Owner**: no longer a role, but the `owner` governance level of a membership with the Administrator role. It is shown as a badge. At least one owner is kept (`LAST_OWNER`), and only an owner appoints or removes an administrator or an owner.
- **D2 — Locked Administrator**: the Administrator system role has every right, with no stored row, and cannot be modified. An organization therefore cannot be locked out. Member and Viewer have editable defaults and can be reset to them.
- **D3 — Custom roles**: they can be created, renamed, given different rights and deleted. Deletion is refused (`RESOURCE_IN_USE`) while a member is attached.
- **D4 — The role is a ceiling**: a Viewer, or a role without `process.edit`, who is granted `edit` on a process stays read-only. The sharing screen will say so.

**Governance unchanged.** `memberships.role` remains `owner | admin | member` and becomes the **derived governance level**:
- `owner` or `admin` if and only if the access role is the system Administrator;
- `member` for Member, Viewer and any custom role.

A SQL trigger maintains this equivalence. A historical INSERT or UPDATE that sets only `role` receives the matching system role; an inconsistent access role is refused. The SQL read functions (`scalengi_can_read_process`…) and the administrator bypass on resources therefore stay identical. A custom role, however broad, never bypasses resource rights.

**Rights catalog** (`corePermissions` in `@scalengi/contracts`, stable keys). The table gives the Member and Viewer defaults.

| Family | Right | Covers | Member | Viewer |
| --- | --- | --- | --- | --- |
| Diagrams | `process.read` | Open, read, present, see the accessible catalogs | ✓ | ✓ |
| Diagrams | `process.edit` | Draw, properties, links, responsibilities, imports into a diagram | ✓ | — |
| Diagrams | `process.export` | PNG, SVG, BPMN and other export formats | ✓ | ✓ |
| Diagrams | `process.share` | A diagram's access and public link | ✓ | — |
| Diagrams | `process.versions` | Capture, move forward, approve and restore versions | ✓ | — |
| Diagrams | `process.comment` | Feedback and comments | ✓ | ✓ |
| Catalogs | `catalog.create_process` | Create diagrams in an authorized catalog | ✓ | — |
| Catalogs | `catalog.configure` | Configure an authorized catalog, its categories and its rights | ✓ | — |
| Catalogs | `catalog.create` | Create catalogs | — | — |
| Repository | `inventory.read` | View inventories and objects | ✓ | ✓ |
| Repository | `inventory.edit` | Modify objects | — | — |
| Repository | `inventory.configure` | Metamodel, import, initial model | — | — |
| Reports (removed) | `reports.read` | View reports | ✓ | ✓ |
| Reports (removed) | `reports.manage` | Create, modify and share reports | ✓ | — |
| Cases (removed) | `cases.read` | View cases | ✓ | ✓ |
| Cases (removed) | `cases.operate` | Open cases and move them forward | ✓ | — |
| Administration | `org.settings` | General: name, languages, BPMN, modules | — | — |
| Administration | `members.manage` | Users and role assignment | — | — |
| Administration | `roles.manage` | Access roles and business functions | — | — |
| Updates ([ADR 0037](0037-version-checks.md)) | `updates.read` | Notification of a new release and installed version | — | — |

**Parity.** The Member defaults reproduce exactly what a member can do today; ✓ rights always apply subject to resource rights. Inventory, Telemetry and catalog creation were reserved to administrators: they are not granted by default. An administrator can open them to Member or to a custom role.

**Extensions.** An extension declares its rights in its manifest. Telemetry declares `data.read` (Member, Viewer), `data.manage` and `data.keys` (none by default). The Core names no extension (ADR 0030). It refuses a right unknown to the loaded registries. A right of a disabled module stays stored but has no effect.

**Evaluation.** The SQL function `scalengi_actor_access()` (`SECURITY DEFINER`, fixed `search_path`) returns the governance level and the rights of the transaction's current user (`app.user_id`, `app.org_id`), never another user's. The Core and the extension services use it without read rights on the role tables. `Actor::can(right)` is true for the system Administrator, otherwise only if the right is granted. `Actor::require(right)` returns `403 FORBIDDEN`.

**API.** `GET /workspace` exposes `accessRoleId` and `permissions` for each organization (effective rights, for display; the server remains the authority).
- `GET /access-roles` returns the roles, their rights, their member count and the catalog of available rights.
- `POST /access-roles`, `PUT /access-roles/{id}` and `DELETE /access-roles/{id}` are reserved to `roles.manage`. They take the exclusive organization lock and are audited.
- Members keep `role` (governance). The optional `accessRoleId` chooses Member, Viewer or a custom role when `role = member`.

**Accepted limit — export.** PNG, SVG and BPMN exports are produced in the browser from data the person can already read. `process.export` therefore hides the export commands, but cannot prevent copying what is readable. The right that protects the data remains `process.read`.

## Threats addressed

- **Privilege escalation.**
  - Changing a role's rights requires `roles.manage`. The system Administrator is immutable, and its implicit rights are never stored.
  - Appointing an administrator or an owner requires being an owner, as today.
  - An unknown right is refused.
  - Delegation without escalation: a non-administrator holding `roles.manage` can add to a role only rights they hold themselves; they can keep or remove those the role already had. With `members.manage`, they can attach someone (themselves included) only to a role contained in their own rights. Without `accessRoleId`, the system Member role is the one checked.
- **Lock-out**: the last owner cannot be removed (`LAST_OWNER`), and the Administrator keeps every right.
- **Leaks between organizations**: tenant RLS policies on the new tables, and composite `(org_id, id)` key constraints.
- **Client cache**: the rights exposed to the Web are only for display; each request rereads the role inside the transaction.
- **Revocation during collaboration**: `process_access` re-evaluates `process.edit` on every commit. A withdrawal therefore switches to read-only (`MODELING_READ_ONLY`), like a resource right revocation today.

## Consequences

- Core migration 026, additive: existing memberships are attached to the matching system role, with no change in behaviour.
- Rust checks: each `admin()` is replaced by the precise right, and the write points on diagrams, catalogs, versions, sharing, cases, feedback, reports and Inventory apply the ceiling.
- The role management screen (matrix) and UI hiding based on rights (`useCan`) are delivered. The flags returned by the API (`editable`, `manageable`) include the role ceiling for the action they announce.
- Rollback: the previous client and server ignore the new tables. `memberships.role` stays accurate, but custom roles and Viewer appear as `member` (a Viewer would get a member's capabilities back).
- Core migration 028 (18 November 2026), additive: `scalengi_account_access()` also returns the name and system key of the account's access role. `GET /workspace` exposes them (`accessRole`) so that the organization selector shows the access role rather than the governance level. Only the signed-in account is concerned, and the RLS of `access_roles` is unchanged.

## Addendum of 19 November 2026 — Deactivating a member

A membership can be deactivated (`memberships.deactivated_at`, migration 029) without being deleted. `scalengi_actor_access()` and `scalengi_account_access()` ignore a deactivated membership. The member is therefore refused on every request to the organization and no longer sees it in their workspace. Their role and functions are kept.

An owner always stays active, and a database constraint guarantees it. Nobody deactivates themselves. Deactivating an administrator requires being an owner.

## Addendum of 5 December 2026 — Fine-grained administration

The Administration family is detailed by [ADR 0039](0039-fine-grained-administration-rights.md): `metamodel.manage` and `odata.manage` are split out of `inventory.configure`, `functions.manage` out of `roles.manage`, `audit.read` opens the audit log, and `auth.manage` is added next to `members.manage` for sign-in modes. Migration 048 grants these keys to the roles that had the broader rights.
