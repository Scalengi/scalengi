# Rust / PostgreSQL identity

Scalengi's accounts, sessions and SSO service ([ADR 0009](../../docs/adr/0009-identity-postgresql.md)), under the same licence as the rest of the repository (`LICENSE`). It builds on axum-login, tower-sessions and password-auth; no Node server.

`rust/main.rs` composes HTTP, sessions and life cycle; `config.rs` validates storage and transport; `backend.rs` owns authentication and the atomic per-account counter; `auth.rs`, `admin.rs` and `oidc.rs` hold the provider use cases; `db.rs` connects with the limited role and frames administrative transactions. `oidc_transport.rs` handles OIDC code/PKCE and verifies RS256 signatures through jsonwebtoken/AWS-LC; `postgres.rs` limits SQLx to PostgreSQL and `session_store.rs` keeps the MessagePack session format with atomic creation and no DDL. `oidc_refresh.rs` reloads stored settings between instances, failing closed; `cookie_policy.rs` applies the policy to deletion cookies. Queries are parameterized. Organization memberships and permissions live only in the Core API.

Two separate SQL identities: owner/migrator for operator tools, `identity_app` for the server. The runtime runs no DDL or migration; it checks privileges and schema version at startup. The pool is capped at 16 connections, queries at 10 s, lock waits at 5 s and password hashing at four concurrent tasks. Bootstrap and administration mutations take a shared transactional lock; sign-in locks only its account after the hash check. A concurrent reset cannot let old credentials through. SQL logs and OIDC URLs carrying codes are never exposed.

Required variables: `SCALENGI_AUTH_DATABASE_URL` and `SCALENGI_AUTH_ALLOWED_ORIGINS` (exact origins). `SCALENGI_AUTH_COOKIE_SECURE` defaults to true, and `auto` means true when every origin is HTTPS; false is allowed only with loopback origins and a loopback bind, unless `SCALENGI_AUTH_PRIVATE_NETWORK=true` says the service sits on a private container network that only the Core reaches (the one-machine `compose.yml`): it may then bind to that network and accept the plain HTTP origin the operator names (`SCALENGI_URL`). Production: HTTPS for clients, a private identity network, separate application role and operator secrets. The default bind is loopback; set `SCALENGI_AUTH_BIND=0.0.0.0:8788` explicitly when deploying the image on its private network. `/health` also checks access to the SQL settings; `--healthcheck` probes that route. Graceful shutdown on SIGTERM/SIGINT.

First administrator: set `SCALENGI_AUTH_BOOTSTRAP_TOKEN`, or `SCALENGI_AUTH_BOOTSTRAP_TOKEN_FILE` (mode 0600), with at least 32 characters, then call `POST /api/auth/register` with `setupToken` in the body. Without a configured token, no first account can be created. The token works once and can be removed afterwards. A refused request never reaches Argon2; one registration at a time computes a hash per instance, the next ones get 429.

Sign-in attempts: the Core API applies the progressive delay per account and address. This service locks an account for 15 minutes after 50 failures, as a guard against distributed guessing. Wrong current passwords when changing a password count toward that lock, and five in one session end the session.

```sh
cargo build --locked --manifest-path services/identity-api/Cargo.toml
python3 scripts/prepare-identity-database.py
SCALENGI_IDENTITY_DB_PORT=5461 docker compose --env-file .tools/identity-postgres.env -p scalengi-identity-dev -f deploy/compose.identity-database.yml up -d --wait
python3 scripts/migrate-identity.py
python3 scripts/dev-identity.py
```

Tools run from the repository root. See [Run the identity database](../../docs/operations/identity-postgresql.md). `cargo test` runs the tests that need no SQL; the PostgreSQL tests marked `ignore` all run, none skipped, through `python3 scripts/test-identity.py`, on a throwaway Docker project on 5460; `--container` adds the non-root image. The test also covers restore and two native processes.

The security log of the instance ([ADR 0046](../../docs/adr/0046-security-journal.md)) lives in `security_events`: `journal.rs` writes the events, in the transaction of the change they describe, and applies the retention every hour; `journal_api.rs` reads and exports them for instance administrators. The runtime role cannot change or delete an event.

`second_factor.rs` holds the time-based codes, the recovery codes and who must have them ([ADR 0063](../../docs/adr/0063-second-factor.md)). `SCALENGI_AUTH_ENCRYPTION_KEY` (or `_FILE`, 64 hexadecimal characters) encrypts the secrets; without it nobody can turn a second factor on.

`integrity.rs` is the operator command `verify-journal`: it checks the chain of fingerprints that `journal.rs` extends every ten seconds ([ADR 0053](../../docs/adr/0053-log-integrity.md)).

Open sessions ([ADR 0048](../../docs/adr/0048-open-sessions.md)): identity migration 004 adds to each row of `tower_sessions` its account, a random handle, its dates, browser and client address. `devices.rs` describes a session at most once a minute, lists the sessions of an account and closes them; each close is written to the security log.

JSON logs for sign-in, sign-out, sensitive access and administrative actions are built in; their collection and retention are configured by the host. E-mail invitations and password recovery are not provided.

Dependency audit: RSA/openidconnect and the unused MySQL driver are removed from the lockfile, and cargo-audit passes without exception ([decision](../../docs/adr/0013-identity-oidc-aws-lc.md), [review](../../docs/security/identity-rsa-review.md)). This does not replace TLS, SSO and MFA qualification with a real external provider.

The Core and the interface expose the SSO configuration to the instance administrator, with a Microsoft Entra ID preset. Specific tenant, immutable identity and confirmed local linking; no implicit business right. Settings are read again between processes; pending flows are cancelled after a provider change. [Entra guide](../../docs/operations/sso-entra.md), [ADR 0035](../../docs/adr/0035-identity-administration-sso.md). Revocation only in Entra does not close existing Scalengi sessions.
