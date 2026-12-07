# Extension protocol — Core gateway and extension service

Contract version **1**, [ADR 0031](../adr/0031-distributed-extensions-and-bsl-license.md). Code: `python3 scripts/repo.py show extension-gateway`.

Scalengi 1.0.0 ships no extension. This page describes the contract a separately distributed extension follows. The examples use an extension called `telemetry`.

A containerized extension is a private service. The browser and producers talk only to the Core. The Core applies its checks, then forwards the call with a signed context. The service checks membership and rights again in its own transaction, under RLS.

## Configuration

| Side | Variable | Role |
| --- | --- | --- |
| Core | `SCALENGI_EXTENSIONS` | Comma-separated list of `id=url`. Example: `telemetry=http://telemetry:4100`. Eight at most. |
| Core | `SCALENGI_EXTENSION_<ID>_SECRET` or `_SECRET_FILE` | Secret shared with this extension, at least 32 characters. |
| Service | `SCALENGI_EXTENSION_SECRET` or `_SECRET_FILE` | The same secret. |
| Service | `DATABASE_URL`, `HOST`, `PORT` (4100 by default), `NODE_ENV` | Shared database and listener. |

The URL has no path, credentials or parameters. The Core refuses to start if an extension is configured without a database, identity and public origin, or if an identifier is declared twice, including one compiled into the binary.

The service port must never be published outside the private network: the secret protects against a network neighbour, not against deliberate public exposure.

## Signed context

Header `x-scalengi-context`: `hex(payload).hex(HMAC-SHA256(secret, payload))`. The payload is a closed JSON object:

| Field | Content |
| --- | --- |
| `contract` | Protocol version, `1`. |
| `extension` | Recipient identifier. |
| `purpose` | `manifest`, `call`, `machine` or `hook`. |
| `requestId` | Core correlation identifier. |
| `nonce` | Single-use UUID. |
| `expires` | Unix seconds, 30 seconds after signing. |
| `user`, `organization` | Human caller and organization; `null` for `manifest` and `machine`. |
| `body` | SHA-256 of the exact request body. |

The service always refuses with `401 EXTENSION_CONTEXT_REJECTED`, without saying why: missing or wrong signature, modified payload, unknown field, other extension, other purpose, other body, expired or future-dated context, context already seen. The signature is compared in constant time before the payload is read.

The context **identifies** the caller; it does not **authorize** them. A valid context for a non-member gets `403`.

Known limit: the memory of contexts already seen belongs to each process. With several service instances, an intercepted context could be presented once to another instance during its 30 seconds. It would still be bound to the same body, user and organization.

## Service endpoints

| Method and path | Use | Body |
| --- | --- | --- |
| `GET /health/live`, `/health/ready` | Probes, no context. | — |
| `GET /internal/v1/manifest` | Discovery. | — |
| `POST /internal/v1/call` | Human route. | `operation`, `id`, `child`, `element`, `input`, `query` |
| `POST /internal/v1/machine` | Machine route. | `operation`, `secret`, `input` |
| `POST /internal/v1/hook` | Extension point or event. | `hook`, `input` |

Discovery returns `contract`, `manifest` (identity, version, dependencies, tables, routes) and `budgets` (network envelopes per route). An error carries an HTTP status and `{"error":"CODE"}`. No public route exists on this port.

## Discovery

The Core queries each extension before serving, then every 30 seconds, or every 3 seconds while an extension is missing. It refuses the whole extension if:

- the contract version differs;
- the identifier is not the configured one;
- a dependency is not installed;
- a route is malformed, leaves `/api/v1/`, or reuses a path and method of the Core or another extension;
- a human route does not require the extension's module, which would make it impossible to turn off per organization;
- a budget is unknown or out of bounds.

A missing extension never prevents the Core from starting. Core routes always win: an extension's routes are resolved only after them.

## Gateway

For a human route, in this order: refuse any `Authorization`, session, CSRF and origin, actor budget, path identifiers, organization, bounded JSON body, membership and active module. For a machine route: the same transport checks as in-process ingestion. The service repeats the membership and module checks.

| Situation | Core answer |
| --- | --- |
| Service unreachable, timed out, unreadable or oversized answer | `503 EXTENSION_UNAVAILABLE` |
| Service refuses the Core's context (secret or clock) | `503 EXTENSION_UNAVAILABLE`, error logged |
| Business error from the service | Same HTTP status and error code |
| Extension never discovered since the Core started | `404`: its routes are unknown |

Checks come before availability: an anonymous caller gets `401` whether the service answers or not.

## Service SQL role

The service connects under its own role, `scalengi_<id>`. It refuses to start under another role, a superuser or RLS-exempt role, or a role that owns its tables. The extension's migration creates this role without login; the operator gives it `LOGIN` and a password.

| Scope | Rights |
| --- | --- |
| The extension's tables | Those of the application role on the same tables. |
| Organizations, memberships, diagrams, catalogs, permissions, functions, documents, elements, inventory definitions and objects | Read only, under the same row policies as a member. |
| Audit log | Read and append. |
| Accounts, versions, restores, feedback, collaboration | None. |

Row locks `FOR SHARE` and `FOR UPDATE` require an `UPDATE` right on a column in PostgreSQL. The role therefore gets `UPDATE(id)` on `organizations`, `processes` and `modeling_documents`, and on no other column. Row policies and foreign keys still apply to that column.

An extension role cannot run `migrate`.

## Deployment

The extension ships its own Compose file, overlaid on the Core's, with no published port. Order: backup, `migrate`, role password, then start the extension with its database URL and secret, and set `SCALENGI_EXTENSIONS` on the Core. The extension publishes the OpenAPI of its routes.

## Extension points

Some Core use cases consult the extension. In process, this happens inside the Core transaction. Behind the gateway, these are short calls made while the Core holds its transaction and the organization lock. The manifest declares those the extension serves, in `hooks`.

| Point | When | Timeout | If the service does not answer |
| --- | --- | --- | --- |
| `inventoryOverlay` | Inventory page | 2 s | Result without overlay: stored values are shown. |
| `inventoryDefinition` | Saving an inventory definition | 3 s | `503 EXTENSION_UNAVAILABLE` if the module is on for the organization; ignored otherwise. |
| `versionRestore` | Before restoring a version | 3 s | Same. |

For the overlay, the extension returns only values per object and a summary. The Core computes the page itself: filters, search, paging and rights stay with it. The summary is placed in the answer under the extension's identifier, in the portable field `liveValues`.

The service answers these points without taking the organization lock, which the Core already holds: taking it again from another connection would wait for the caller. It checks membership and stays under RLS. For `versionRestore`, it does not check the right to edit the diagram again: the Core checks it later in the use case and cancels everything otherwise. The returned state never reaches the user.

An extension configured but never discovered is treated as silent: both mandatory checks refuse for organizations where its module is on.

## Durable events

What must happen after the Core commits is not a call. The Core writes an event to `extension_events` **inside the use case transaction**: the event exists if and only if the use case is committed.

- **Current use:** `versionRestored`, which restores the associations of elements still present after a restore. The restore is therefore not atomic with the extension: between commit and delivery, an indicator can be missing on a restored element.
- **Delivery:** right after commit, then every 3 seconds. Oldest first; while an extension does not answer, its events wait in order.
- **At least once:** the extension records each event received in the same transaction as its effect, and ignores a second delivery. Several Core instances can therefore deliver without coordination.
- **Final refusal:** an event the service refuses for any reason other than unavailability is marked `rejected`, logged and kept, and does not block the next ones.
- **Rights:** a member can write an event only for their organization and under their own name. No request reads events back. Delivery belongs to no user: its transaction declares itself through a setting, like the user and organization context. An extension role has no right on this table.

Limit: settled events are not purged yet.

## Interface loaded at run time

An extension's interface is never compiled into the application. The shell loads it at startup, before its first render, from the application's origin: the content security policy stays `script-src 'self'`.

| Item | Role |
| --- | --- |
| `GET /api/v1/extensions` | Public, like the application. Lists installed extensions: identifier, label, description, entry module and stylesheet. |
| `/extensions/<id>/<file>` | Interface files, served by the Core. In process, it reads them from the folder the extension provides. Behind the gateway, it asks the service (`GET /internal/v1/web/<file>`, signed context) and keeps them in memory per version. |
| `/host/v1/react.js`, `react-jsx-runtime.js`, `scalengi.js` | Stable modules published by the shell. An extension's interface imports only these: one React instance on the page. |

The **host contract** is `apps/web/src/host/v1.ts`: components, hooks and types the extension can use. It is additive: removing or changing an export breaks deployed extensions. The build generates `scalengi.js` from this file and a test checks that they stay aligned.

The manifest declares `web: { entry, style }`, `label` and `description`. Only plain file names of known types are served (`js`, `css`, `map`, `json`, `svg`, `png`, `woff2`): no relative path, no HTML.

The entry module exports by default `{ id, extension, loadModeling }`. Editor contributions load with the editor, not the shell. A missing or failing extension does not prevent the application from starting: its module switch stays available. A public share page loads no extension.

Interface files are served without browser caching.
