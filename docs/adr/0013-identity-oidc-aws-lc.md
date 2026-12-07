# ADR 0013 — OIDC on AWS-LC and limited PostgreSQL dependencies

Accepted on 10 October 2026, in the owner's request to fix the RSA finding.

## Context

openidconnect 4.0.1 pulls a vulnerable RSA crate, with no feature to remove it. The tower-sessions-sqlx-store 0.15 store also enables the SQLx aggregator: the MySQL and SQLite drivers are resolved in Cargo.lock and MySQL pulls the same RSA crate, even outside the compiled PostgreSQL graph. The lockfile scanner must keep seeing them as long as they exist.

## Decision

OAuth2 5 keeps random generation, PKCE S256, the code exchange and client authentication. The `oidc_transport.rs` adapter applies the existing OIDC code flow with jsonwebtoken 10.4.0, using AWS-LC exclusively. The platform performs no RSA operation itself. RS256 remains the accepted algorithm; HMAC algorithms, `none` and unknown JOSE extensions are refused.

Exact issuer, audience, subject, expiry, iat/nbf, nonce, azp and at_hash are validated. The callback is consumed before validation and the session is renewed. Verified domain and e-mail, account linking and bootstrap/JIT stay in `oidc.rs`. Keys come only from the JWKS discovered from the administered issuer. They are reread on every callback to support rotation without accepting an old cache; if unavailable, sign-in is refused. No change to organization rights.

All OIDC responses are bounded to 256 KiB and the ID token to 32 KiB; HTTP: 5 s to connect, 15 s in total, redirects disabled. The adapter accepts the advertised `client_secret_basic` and `client_secret_post` methods; basic by default, as OIDC specifies. An HTTPS issuer cannot provide an HTTP endpoint. Transport errors are generic, with no token, code or secret.

Like the Core, identity depends only on sqlx-core and sqlx-postgres. `postgres.rs` exposes the primitives needed. `session_store.rs` implements the tower-sessions port with parameterized SQL and the previous MessagePack Record format, the same table, expiry and cookies. Atomic INSERT on create: a collision does not overwrite another account's session. No runtime DDL mechanism and no additional driver.

## Consequences and validation

Two small, tested adapters are maintained by the platform. Expiry cleanup keeps the tower-sessions mechanism. The recipe checks the former binary format, collisions, expiry, deletion, storage shared between two processes, restore, a real test provider (code, PKCE, signature, rotation) and refusals. No migration, UUID or public configuration changed. The independent Views package is unchanged.

No security exception and no relaxing of the gate. The real external provider and production guarantees remain a separate recipe. Plan and evidence.
