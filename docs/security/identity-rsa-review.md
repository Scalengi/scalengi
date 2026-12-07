# Review of the OIDC provider's RSA advisory

10 October 2026. **Finding fixed by removing the dependencies; no exception enabled.**

Current state: openidconnect and rsa have disappeared from Cargo.lock, including the resolution of the unused MySQL driver through the SQLx store. OIDC verification is kept with OAuth2 and jsonwebtoken/AWS-LC; PostgreSQL sessions stay compatible. cargo-audit updated: no finding, no ignore. [ADR 0013](../adr/0013-identity-oidc-aws-lc.md).

## Initial analysis, kept for provenance

The following paragraphs describe the replaced version and a proposed exception that was never enabled.

The audit of `services/identity-api/Cargo.lock` reported `rsa 0.9.10`, RUSTSEC-2023-0071, CVSS 5.9 (medium), transitively through `openidconnect 4.0.1`. [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2023-0071.html): potential recovery of a **private key** by observing the timing of RSA operations; no published fix declared. The separate warning about yoke-derive 0.8.3 being yanked from the registry was fixed by a pinned update to 0.8.4.

Local reading: the provider's callback calls `id_token.claims` with `id_token_verifier`, then checks the access token hash. In the exact openidconnect 4.0.1 source, `src/core/crypto.rs::verify_rsa_signature` builds `rsa::RsaPublicKey` from the public n/e parameters and calls `verify`. The identity sources build no RSA private key and neither sign nor decrypt with RSA; the password library is separate. The OIDC client secret is an OAuth secret, not an RSA private key of the service. This is an analysis of the path used, **not a formal proof of every transitive branch**. The vulnerable dependency stayed in the lockfile and had to remain visible.

Proposal submitted for review: an exception limited to **RUSTSEC-2023-0071, rsa 0.9.10 through openidconnect 4.0.1, only in services/identity-api, public OIDC verification**. Owner: Corentin Petitdemange. Review no later than **8 January 2027** (90 days), sooner on any update or change of crypto use. No other advisory or component excluded. The gate would have had to check the exact version, scope and deadline and refuse the exception if the sources added RSA signing, decryption or private keys. An exhaustive scanner keeps running; other findings keep blocking.

[SECURITY.md](../../SECURITY.md) states that any relaxing requires an explicit change of the gate and its review. This proposal was never an authorized exception. The register stays empty. The alternative chosen was to keep the gate closed and replace the OIDC dependency with a maintained implementation without this finding, with a full SSO recipe; never patch cryptography arbitrarily or silently remove the OIDC capability.

## Dependency update — 15 October 2026

Unrelated to the former RSA finding: on 14 October RustSec announced advisories RUSTSEC-2026-0346/0347/0348/0349 on rustls 0.23.45. A targeted fix to 0.23.46 in the Core and Identity lockfiles, followed by exhaustive audits of both services that passed with no exception. PostgreSQL, OIDC and restore tests were replayed before the build was validated.
