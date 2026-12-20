# ADR 0048 — Open sessions of an account

18 December 2026 — accepted, backlog item #68 of the release after 1.2.

## Context

A person could not see where their account was signed in, nor sign out a browser left open on another computer. Changing the password closed every other session, but only as a side effect. An instance administrator had no way to sign out a person who lost a laptop, short of deactivating the account. The sessions live in the identity service (`tower_sessions`), whose identifier is the secret of the cookie: it can never be shown.

## Decision

- **Where it lives**. Identity migration 004 adds to each session row its account, a random **handle**, when it was signed in and last seen, the browser and the client address. The columns live on the session row: a session that ends, expires or is closed takes them with it, and no other table must be kept in step. The handle is what screens show and what a close names; the session identifier never leaves the service.
- **When it is written**. On the first signed-in request of a session, then at most once a minute, by the middleware that already enforces the maximum age. A failure is logged and the request goes on. Browser and address come from the headers the Core builds (ADR 0046); a request without them keeps the values already known.
- **What a person does** (Mon compte → Open sessions): list their sessions, this one marked; close one other session; close all the others. The current session closes with the usual sign-out. Closing all the others also changes the account's session version, so a session opened before the upgrade and never described is closed too; this session signs in again under a new cookie.
- **What an administrator does** (Administration → Users, for an instance administrator): close every session of another account. Their own sessions are closed from Mon compte.
- **Rights and traces**. Every close needs the session and its security token; the administrator route also needs the instance administrator role, checked by the identity service. Each close is an event of the security log: `session.revoked`, `session.others_revoked`, `session.revoked_by_admin`.
- **A closed session stays closed**. The session store only updates a session that is still stored and never recreates one: a request of the closed browser that was already in flight, and saves its session after the close, cannot bring it back.
- **Live connections**. The Core checks the session of a live stream every second; a closed session fails that check, and the stream ends with its presence released, as for a sign-out.

## Consequences

- A session opened before the upgrade is listed from its next request only.
- The browser shown is what the browser says about itself: a hint, not a proof. The address follows `TRUSTED_PROXY_IPS`, and the /64 network for IPv6.
- A list holds at most 100 sessions, the most recently seen first.

## Verification

`python3 scripts/test-identity.py` covers listing, closing one, closing the others, the administrator close, rights and the journal on PostgreSQL. `tests/e2e/account-sessions.mjs`, run by `python3 scripts/test-sso.py`, runs the Core, the identity service and both screens together.
