# ADR 0054 — View as a role or a function

22 December 2026 — accepted, backlog item #72.

## Context

An administrator sets access roles, functions and catalog rights, but could not see the result: they always read everything. The only way was a second account, given the right role and function, then signed in elsewhere. Hiding buttons in the browser would not answer: what a person reads is decided by the server, partly by PostgreSQL row-level security.

## Decision

- **What is simulated**. An access role, a function, or both. A part left out stays the administrator's own. "No function" is a choice of its own. The result is what a member with that role, that function and **no personal right** would read; rights the administrator holds by name (owner of a catalog, a share) are set aside as soon as one part is simulated.
- **How the server does it**. Each request carries the choice in `x-scalengi-view-as: role=<id>;function=<id or none>`. In one transaction, the Core checks that the real account is still an administrator, resolves the role and the function, adds a **temporary member** who holds them, switches the transaction to `READ ONLY`, answers as that member with the usual checks and row-level security, then rolls back. No rule of access is written twice, no table or migration is added, and the member never exists for another transaction.
- **Read only, three times**. Every operation not declared a read is refused with `VIEW_AS_READ_ONLY`; PostgreSQL refuses a write or a row lock in a read-only transaction; and the transaction never commits. A read that used to lock a row reads one repeatable snapshot instead.
- **Never silently one's own**. A malformed header, a role or function deleted meanwhile (`VIEW_AS_INVALID`) or an administrator demoted meanwhile (`VIEW_AS_FORBIDDEN`) is an error, never an answer with the administrator's rights. The interface then only offers to leave.
- **What stays out** (`VIEW_AS_UNAVAILABLE`). Whatever concerns the account or the whole installation: sessions, password, sign-in settings, instance administrators; also the live stream of a diagram, the discovery of an OData source and the services of extensions. The temporary member appears in no list and no count.
- **Traces**. `POST /api/v1/view-as` records `view-as.started`, `view-as.changed` and `view-as.exited` in the audit log, in the name of the real administrator, with the names of the role and the function. Taking data out needs a trace, which a view cannot write: server exports are refused.
- **In the interface**. "View as…" sits in the account menu, for administrators of the open organization. A strip on top of every page and a frame around the window name the role and the function, with "Change" and "Exit"; in full screen, a compact copy stays above the diagram; the tab title starts with them. The choice is kept per tab: a refresh keeps it, another tab never gets it, signing out or changing organization ends it. Entering, changing and leaving mount every screen again, on the same page.
- **In the editor**. No session, lock or presence: colleagues see nobody arrive. The diagram follows the journal every five seconds, and an edit is taken back with the reason.

## Consequences

- One function at a time. Someone who holds several cannot be shown exactly.
- With a function and no role, the administrator role still opens everything; the dialog says so.
- A preview shows what a role allows, not what one given person sees: their personal shares, favourites and own entries are not included.
- Each previewed request writes a few rows and rolls them back: about five milliseconds, and no lock others wait for.

## Verification

`services/core-api/tests/integration/view-as.test.ts` compares every read of the protocol with the answer to a real member who holds the same role and function, sends every write and checks that nothing is kept, and covers refusals and traces. `tests/e2e/view-as.mjs` goes through the interface: choice, strip, refresh, second tab, editor, full screen, phone, deleted role, exit.
