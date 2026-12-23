# Authorization

Responsibility: the decision actor + organization + action + resource; do not confuse access role and business function. See [ADR 0004](../adr/0004-identity-and-catalog.md) for identity and persistence.

Invariants to preserve: deny by default; checks on reads, writes, exports, search, streams and jobs; the UI has no authority; revocation applies to open connections.

Essential scenarios: cross-tenant access by a known ID, reader role, privilege escalation, right removed during a session.

## Access roles and rights

[ADR 0032](../adr/0032-access-roles-and-rights.md). Each membership carries an access role (`access_roles`): system Administrator, Member and Viewer, plus custom roles. The role caps what the person can do; catalog and process rights say on what. `Actor::can` / `Actor::require` in `services/core-api/rust/modules/authorization/repository.rs`: the system Administrator can do everything, others only what their role grants. `memberships.role` remains the governance level (`owner | admin | member`), maintained by a SQL trigger; only the system Administrator bypasses resource rights.

- Ceilings per operation: `ceiling()` in `services/core-api/rust/application/handlers/mod.rs`. Ceilings per resource: `catalog::permission` (catalog levels), `process_access` (editing), `manage(…, right)` (sharing, versions).
- Evaluation: `scalengi_actor_access()` (`SECURITY DEFINER`) returns only the rights of the transaction's account and organization; extension services use it without reading the role tables.
- Fine-grained administration ([ADR 0039](../adr/0039-fine-grained-administration-rights.md)): `org.settings`, `catalog.configure`, `metamodel.manage`, `odata.manage` (tool settings) and `members.manage`, `roles.manage`, `functions.manage`, `audit.read`, `auth.manage` (administration). Changing the audit log retention stays with the system Administrator; `auth.manage` never gives instance administration.
- Category rights ([ADR 0041](../adr/0041-category-rights.md)) add to catalog rights on one category.
- Delegation without escalation: with `roles.manage` or `members.manage`, a non-administrator adds or assigns no more than they hold; they can keep or remove the rights already on a role.
- API: `GET|POST /access-roles`, `PUT|DELETE /access-roles/{id}`; `accessRoleId` on members and `accessRoleId`/`permissions` per organization in `GET /workspace`.
- View as ([ADR 0054](../adr/0054-view-as.md)): an administrator reads the organization as an access role and/or a function, through a temporary member in a read-only transaction that always rolls back. A new operation is refused in a view until `Operation::writes` declares it a read; a new read that locks a row must not lock when `tx.viewing()`; a new list of people must leave the temporary member out.
- Recipes: `services/core-api/tests/integration/access-roles.test.ts` (defaults, exposure, isolation, Viewer ceiling, custom roles, delegation), Rust tests `access_role_caps_resource_grants` and `core_permissions_match_the_public_contract`.
- Limit: exports are produced in the browser from readable data; `process.export` is enforced by the interface.
