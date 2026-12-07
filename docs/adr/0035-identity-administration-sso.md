# ADR 0035 — Identity administration and SSO

24 November 2026. Status: accepted, requested by the owner.

## Context

The Rust provider already has OIDC configuration, code/PKCE, RS256 validation and protected administration. The Core relayed only local account operations; the interface could neither offer SSO nor configure its provider. Organization roles must stay independent of the identity administration role.

## Decision

Keep the existing provider and its storage. The Core relays a closed list of OIDC operations and an identity administration capability, with bounded schemas, controlled cookies and Origin/CSRF protection on mutations. Identity remains the authority for the installation administrator role; no organization permission gives that access. The identity role grants no implicit business access.

The configuration is global to the installation. The client secret stays injected by the operator, absent from the panel's requests and responses. The public configuration gives only the information needed to sign in. Flow starts may redirect to the configured provider; returns may redirect only to an internal path. Callbacks go through the same domain as the application and keep the HttpOnly server session.

The UI provides the existing OIDC settings and keeps the local fallback by default. No SAML, no identity based on proxy headers, no automatic group mapping and no new service. SSO account creation gives no organization membership.

The Microsoft Entra ID preset uses an explicit tenant GUID, an exact issuer and the signed `tid` claim, in addition to signature, audience, nonce and PKCE. A missing `email_verified` is tolerated only in this mode; it never allows implicit linking of an existing account or promotion to administrator. The owner of a local account can start a link through a protected POST after confirming their password; their identity, session version and matching e-mail are rechecked in the transaction. The immutable issuer/subject identity then finds the account. Older sessions are invalidated when the link is created.

The existing `oidc_refresh` middleware is kept: each process rereads the persisted settings before deciding on a sign-in method. Discovery is renewed only if their fingerprint changes; an error refuses authentication. Removing the local fallback requires an active administrator actually linked to the current issuer and an SSO proof in their session for the same client and secret. Pending flows carry the provider's fingerprint and are cancelled if it changes, before the code exchange and before the account is resolved. No SQL schema change and no package added.

## Verification

The SSO step tests the refusals, revoked sessions and the real flow with a disposable IdP. A real enterprise provider then requires an operator recipe with its exact issuer, the required claims and the registered public callback.
