# Identity

Responsibility: actors, accounts, sessions and memberships; resource policy belongs to authorization. See [ADR 0004](../adr/0004-identity-and-catalog.md) for identity and persistence.

Invariants to preserve: revocable server session; verified membership; operator bootstrap; cookies and CSRF; no tenant chosen freely by the client.

Essential scenarios: sign-in and sign-out, expiry, revocation, organization change, attempt to attach to a foreign organization.

Accounts and sessions live in PostgreSQL in `services/identity-api`, the platform's Rust service (ADR 0009). The public API relayed by the Core stays limited; UUIDs do not change and the identity admin role does not become an organization owner. [Service](../../services/identity-api/README.md), [operations](../operations/identity-postgresql.md).

OIDC: public API, UUIDs and storage unchanged; OIDC RS256 validated through AWS-LC and PostgreSQL sessions in the previous format ([ADR 0013](../adr/0013-identity-oidc-aws-lc.md)). Accounts give no implicit organization right.

SSO administration and Entra ID ([ADR 0035](../adr/0035-identity-administration-sso.md)). The closed public list adds `GET /api/auth/oidc/config`, `GET /api/auth/administration` (`canManageIdentity`, `canLinkSso`), `GET/PATCH /api/admin/settings/oidc`, `GET /api/auth/oidc/start`, `GET /api/auth/oidc/callback` and `POST /api/auth/oidc/link`. The strict, bounded contracts are in `packages/contracts/src/authentication.ts`, the canonical routing and the OpenAPI in the Core. The link POST requires Origin/CSRF, an active session and `currentPassword`; only the server produces the authorization URL. No user administration proxy is opened. The client secret is injected by the operator; the panel only reports whether it is set. [Entra configuration and revocation limits](../operations/sso-entra.md).

Security log ([ADR 0046](../adr/0046-security-journal.md)): `GET /api/admin/security-events`, `POST /api/admin/security-events/export` and `GET/PATCH /api/admin/settings/security-retention`, for instance administrators only. Events live in `security_events`, which the runtime can only append to and read; a new action, reason or detail needs its label in the three catalogs, and a web test checks it. Contracts: `packages/contracts/src/security-journal.ts`.

Integrity of the logs ([ADR 0053](../adr/0053-log-integrity.md)): each event is sealed in a chain of fingerprints; `scalengi-identity-api verify-journal` names the first altered event. A new column of `security_events` must be nullable, so that earlier fingerprints stay valid.

Open sessions ([ADR 0048](../adr/0048-open-sessions.md)): `GET /api/auth/sessions`, `POST /api/auth/sessions/close-others` and `DELETE /api/auth/sessions/{session}` for the signed-in account, `POST /api/admin/users/{account}/sessions/close` for instance administrators. A session is named by a random handle, never by its cookie. Contracts: `packages/contracts/src/account-sessions.ts`.

Second factor ([ADR 0063](../adr/0063-second-factor.md)): `/api/auth/second-factor` and its steps `start`, `confirm`, `recovery-codes` and `disable` for the signed-in account; `/api/admin/users/{account}/second-factor` and `/api/admin/settings/second-factor` for instance administrators. The sign-in answers 401 `SECOND_FACTOR_REQUIRED` only once the password is right. A session that must first set one up is refused everything else (`Session::ready` in the Core). Contracts: `packages/contracts/src/second-factor.ts`.

Account list of the instance (backlog #14): the identity service answers `GET /api/admin/users` for instance administrators by pages of at most 500 accounts, with their public columns only, ordered by name then address. Filters `ids` (up to 1000), `email`, `role`, `search`, then `after` and `limit`. The Core never reads the whole list: it names the members of the organization, the address it adds or the administrators it shows.

Sign-in protections: after 50 consecutive failed passwords an account is locked for 15 minutes; from a session, wrong current passwords count toward the same lock and the fifth one ends the session.
