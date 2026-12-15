# ADR 0046 — Security log of the instance

14 December 2026 — accepted, requested by the owner for the release after 1.1.

## Context

The audit log of an organization (`audit_events`) records what its members change. It says nothing about sign-in: a refused password, a locked account, a new instance administrator or a change of SSO settings left a line on standard output only, without the address of the client, and nothing an administrator could read, filter or export. These events belong to no organization: an account may have several, or none.

## Decision

- The identity service keeps a **security log** in its own database, table `security_events` (identity migration 003). It owns the accounts and the sessions, so it can write an event in the same transaction as the change. The organization audit log does not move.
- **Who reads it**: instance administrators only, checked by the identity service on each request. No organization permission opens it, not even the owner's. The Core relays four routes of a closed list: list, export, read and change the retention.
- **What is recorded**: sign-ins, refusals with their reason, locks, sign-outs, expired or closed sessions, password changes, account creation, change, deletion and SSO links, SSO and registration settings, exports of the log and changes of its retention. An event keeps the author, the account concerned, the request identifier, the client address and the client name, with the value before and after. It never holds a password, a token, a cookie or a client secret.
- **Two guarantees**. A change and its event are written together or not at all. A sign-in or a sign-out is recorded on a best effort: a failing log is reported in the service's output and never locks people out.
- **The public answer does not change**. A refused sign-in gives the same answer whatever the reason; only the log says whether the account exists.
- **Origin**. The Core tells the identity service the request identifier, the client address and the client name in headers it builds itself. Headers of the same name sent by a browser are never relayed. The address follows the rule of the audit log: `TRUSTED_PROXY_IPS`, and the /64 network for IPv6.
- **Append-only**. The runtime role may insert and read, not change or delete. Only a database function removes events, according to the retention: 365 days by default, 30 to 3650 days, or 0 for no limit. It refuses to remove an event younger than 30 days, so that an intruder with an administrator account cannot erase their traces.
- **Bounded**. At most 600 refusals are stored per minute and per process; one event then says that the next ones are left out. A page holds 100 events, an export 10,000.

## Consequences

- Names and e-mail addresses are kept in the event, so that a deleted account stays readable. The log is personal data: the retention must match the policy of the company. Standard output still has no address or name.
- A person who types their password in the e-mail field has it recorded as an address. This is the price of showing which address was tried; the log is restricted for this reason too.
- The database owner can still change the table. Sealing the events or sending them to an external system is a separate decision.
- Earlier events are not recovered: the log starts with the upgrade.

## Verification

`python3 scripts/test-identity.py` covers the events, the append-only rights and the retention on PostgreSQL. `python3 scripts/test-sso.py` runs the Core, the identity service and the screen together: rights, forged origin headers, filters, pages, export and absence of secrets. A unit test of the web application checks that every code the service can write has a label in the three languages.
