# Configure Microsoft Entra ID (Azure AD)

Single sign-on is shared by the whole installation. Only the identity administrator sees **Settings → Authentication**; being owner or administrator of an organization does not give that access. Business rights are still managed in each organization.

## Prepare Entra and the server

1. In Entra, register a **Web** application, limited to accounts in your directory. Note the **Directory (tenant) ID** and **Application (client) ID** GUIDs. This integration targets the Microsoft public cloud and one specific tenant; do not use `common`, `organizations` or `consumers`.
2. Register exactly `https://your-instance/api/auth/oidc/callback` as the Web redirect URI. Scalengi uses the **authorization code flow with PKCE**, not the implicit flow. The requested scopes are `openid email profile`; no Microsoft Graph permission is needed.
3. Include the `email` claim in the ID token, especially for accounts where it is not provided by default. A UPN or display name does not stand in for an e-mail. Restrict access to the enterprise application to authorized people and apply your MFA and Conditional Access policy in Entra.
4. Create a client secret and give it **only to the identity-api service**, through your hosting's secret manager: `SCALENGI_OIDC_CLIENT_SECRET` or `SCALENGI_OIDC_CLIENT_SECRET_FILE`. For a file, use mode `0600`, ownership that lets the service UID read it, and no mount in the Core or the front end. Host variables are not passed to a container automatically: declare the injection in the deployment. Restart the identity processes after adding or rotating the secret. Never put it in the repository, a ticket, the browser or a `VITE_*` variable.

Microsoft documents the [OIDC endpoints](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc), the [ID token claims](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) and the [optional claims](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference).

## Turn it on in Scalengi

Keep a local administrator session and its fallback password. In **Settings → Authentication**:

- Choose **Microsoft Entra ID (Azure AD)** and enter the tenant GUID. The issuer is built as `https://login.microsoftonline.com/<tenant>/v2.0` and cannot be edited freely in this mode.
- Enter the client ID and the allowed e-mail domains. The callback address shown is fixed and must match the one registered in Entra.
- Turn SSO on once the panel confirms the server secret is present. Keep local sign-in on while you qualify it.
- Choose explicitly whether new accounts can be created at their first sign-in, and the default access role they get. Groups and roles sent by Entra are not imported.

An existing local account is linked from **My account → Link my account to SSO** (also available in the authentication panel). Confirm the local password, then sign in to Entra with the same e-mail address. The operation keeps the UUID and memberships, then invalidates the account's old sessions. An identity already linked to someone else, a session revoked during the flow or a changed configuration is refused.

The Entra e-mail address can change and is not enough proof of owning an account. Scalengi uses the issuer and the signed `sub` to find an identity already linked, and also checks the `tid` tenant. When Entra does not provide `email_verified`, automatic linking by e-mail and automatic bootstrap of an administrator stay forbidden. For this provider, set up administration locally, then link it explicitly. The initial administrator e-mail setting is not enough to promote an Entra account.

**Accounts prepared in advance (other OIDC providers).** An account created by an administrator in SSO mode, with no linked identity yet, is linked at the first SSO sign-in whose e-mail the provider declares verified (`email_verified: true`). This trusts the provider: it must not let a user choose or change an address it declares verified. Once linked, the identity is found by issuer and `sub`, and an account can carry only one identity per issuer. If in doubt about the provider, keep `SCALENGI_OIDC_REQUIRE_VERIFIED_EMAIL=true`, turn off just-in-time creation and prefer explicit linking from **My account**.

Then test a new SSO sign-in in a private window. Turn local sign-in off only after at least one active administrator has been linked and tested. The server requires an administrator link for the current issuer and proof of an SSO sign-in in the session of the administrator who removes the fallback, with the same client and secret; the initial administrator e-mail must also be set if the local fallback is removed. Keep operator access and a recovery procedure.

## Qualification and revocation

Before opening on the final domain, check: sign-in of an authorized user, refusal of another tenant or an unassigned account, MFA and Conditional Access, no business access before invitation, rights kept on a linked account, secret expiry and rotation, sign-out and deactivation of the Scalengi account. Also check Secure and HttpOnly cookies, HTTPS, and logs without tokens or secrets.

Sign-out invalidates the Scalengi session; it does not close the Microsoft session. Deactivating an account in Scalengi invalidates its sessions. Deactivating it only in Entra does not immediately revoke an open Scalengi session: no SCIM sync, Continuous Access Evaluation or back-channel logout is provided. Set a suitable session lifetime and include Scalengi revocation in your leaver procedure.

Stored settings are read again by the identity processes before authentication; a read or validation error refuses sign-in, without re-enabling a default password. Changing the provider cancels pending flows. Restrict the identity service to the internal network and its outbound traffic to the providers it needs: the generic OIDC mode lets the administrator choose an HTTPS issuer, and is not an anti-SSRF network filter.

`python3 scripts/test-sso.py` tests the Core, two identity processes, PostgreSQL and a throwaway OIDC provider with ephemeral keys. Prepare the test Core database on 5458 and build the contracts, Core and web app first. It does not connect to a real Microsoft tenant: qualify your directory's identifiers and rules separately.
