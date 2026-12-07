# Collaboration — public contract v1

[Decision and threats](../adr/0006-multi-account-collaboration.md), [optional Redis](../adr/0031-distributed-extensions-and-bsl-license.md#10-optional-redis).

API entry: `services/core-api/rust/modules/collaboration/public.rs`. Public dependencies: documents and catalog/processAccess; no reads of their private tables. Documents remains the persistence authority. Its commit checks access again under the diagram lock, checks receipts already accepted, then generation tokens, before applying. The application layer owns the transaction, including SSE reads and the cleanup of revoked sessions.

## Routes

Under `/api/v1/processes/:id/document`: POST `/live/sessions` assigns an editor instance; POST `/live/:child` carries sequence, presence, interaction and lockIds; DELETE `/live/:child` releases that instance; GET `/live/:child?after=revision` is the authenticated SSE stream. POST `/transactions` expects `{sessionId, locks:[{elementId, token}], transaction}`. Contracts in `packages/contracts/src/collaboration.ts` and OpenAPI. The stream uses fetch with the session cookie and the organization header; no secret in the URL.

## Identity and rights

The server derives name, colour, user and tenant. It checks membership and rights on every command and read; identity is checked again at least every second during the stream. A reader can share cursor and selection, with no lock or edit preview. Lower rights keep reading open; a revocation closes the stream and releases the session. Participants and tokens are isolated per organization, document and instance; an instance sees only its own tokens.

## Sessions and locks

Tables `modeling_sessions` and `modeling_locks`, forced RLS and composite foreign keys to the diagram and session. 10-second lease, 2-second client heartbeat; an explicit leave (including pagehide with a keepalive request) or expiry removes presence and locks from reads at once. Stale rows are cleaned on the document's next commands. PostgreSQL, not a server map, assigns reservations between instances. A selection is atomic, with descendants, ancestors and the ends of a link; the UI blocks editing while it is acquired. The targets of an intent can be reserved just before sending; reservations include every node of the preview (neighbouring lane, pool and descendants).

The generation token changes after expiry or reassignment. Saves check, inside the document transaction, the tokens the intent observed, the targets and their dependencies. A direct request does not bypass this check. Retries and lost acknowledgements are reconciled through receipts and the journal. After an instance is lost, a recovered intent that changes an element stays in the conflicts for explicit reapplication; a new lock never authorizes it without the user knowing.

## Stream

SSE reads commits and temporary state every 250 ms, with no transaction open while waiting. The client coalesces messages at 80 ms and waits for a consistent revision before editing. Stale sequences are ignored; geometries are validated by the package; a preview expires after 2 seconds without change. SSE comments every 2 seconds keep an idle stream alive and are recognized by the host adapter's 6-second watchdog; a missing heartbeat always closes the connection and triggers a resume. An invalid preview or a reservation conflict ends the gesture without dropping the stream.

React callbacks and timers are bound to a connection generation; an old stopped mount cannot reopen a stream or reuse a session. Coming back from the browser cache starts a new session and reconciles.

## Limits

100 editor instances per document, 8 per user per document, 200 streams per server, 500 KB temporary body, 1000 selected or previewed elements; temporary publishing 1500 commands per minute per user and 30 openings per minute. Backpressure control and watchdog; resume from the journal even after an interruption or restart. These bounds are not a production load test. Proxy: disable SSE buffering and keep long connections; TLS and secure cookies in production.

Load measurements: [collaboration performance](../performance/collaboration.md).

## Temporary state

Presence, previews, notifications, rate limits and progressive sign-in delays live in the bounded memory of the Core process ([ADR 0042](../adr/0042-single-core-process.md)). Keys include organization, document and session; no payload becomes visible without its validated SQL sequences. Presence and previews expire after 10 seconds. A restart loses only this temporary state: clients renew their presence and reconcile with PostgreSQL, which keeps documents, rights, sequences, leases and receipts.

Tests: `collaboration.test.ts` on real PostgreSQL, client resume tests, the `modeling.mjs` and `two-users.mjs` scenarios with two accounts and several tabs, journal restore and invalidation of restored sessions with RLS.
