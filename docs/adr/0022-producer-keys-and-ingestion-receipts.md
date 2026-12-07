# ADR 0022 — Producer principals, limited keys and batch receipts

15 October 2026, accepted for the requested increment 29. Completes ADR 0020/0021.

Ingestion credentials belong to the platform: PostgreSQL/RLS, organization, authorization, revocation and usage. The private Telemetry alpha.2 package remains the reusable numeric kernel; no identity or PostgreSQL dependency is added to the package. No new server.

A dedicated Bearer token is not a user session. Only the ingestion route accepts this principal; it does not query the identity provider and does not build an administrator Actor. RLS can read the credential row only with its UUID and the computed hash of the presented secret. Production policies check the valid key and its explicit scope, without SECURITY DEFINER. Human policies and deletion restrictions stay in place. No organization access supplied by the client.

Commands take the key's lock, then the organization budget, then the sorted definitions. Revocation and replacement wait for the batch already admitted; once revocation returns, no new batch passes. A key serializes its own commands; different producers do not block drawing. Receipts, values and counters commit together before the response. Deduplication over 24 hours, refusal of commands outside the window and a receipt cap with admission before acceptance. A receipt is not a measurement journal: ClickHouse and historical retention remain separate.

A 256-bit secret from the system source, stored only as a SHA-256 hash, with a public identification prefix; lists never return the secret. Creation with a request UUID avoids a double creation when a response is lost; if the secret is lost, the key must be replaced. Rotation creates a new identity and shortens the old one to ten minutes at most; immediate revocation is possible. Organization credentials are independent of the human account that created them; administrators carry their governance.

The numeric authentication contract is separate from a business token used for case tracking. WIP, process mining, replay and history decisions are not implicitly delivered here. Plan, threats and criteria.

Replacement keeps the deadline and the scope, does not extend the authorization and has only one successor. The old key is marked "to retire", usable during its grace period but not replaceable a second time. A new duration contract is created explicitly with "Add a connection". The receipt belongs to the key: for an identical retry, keep the key as well while it is valid; after replacement, time ordering prevents an old rewrite, but the new credential does not recover the old one's receipt.
