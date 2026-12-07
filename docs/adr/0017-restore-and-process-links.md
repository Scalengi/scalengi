# ADR 0017 — Atomic restore and process links

11 October 2026, scope P1-1/P1-3 authorized by the owner.

Documents adds organizational links from an occurrence to public Catalog targets, a link revision, IDs frozen in the copies and append-only restore receipts. Composite foreign keys prevent foreign or orphan associations; Catalog resolves labels through a batch rights filter. No cross-module access to private tables. A link grants no permission. IDs in the copies are immutable; their public representation is filtered with the current rights.

Restore keeps the UUIDs of the process and of the historical occurrences and creates a backup copy of the current work. Two native transactions (removal, then ordered addition) are recorded in a single PostgreSQL transaction together with the entry, responsibilities, links and receipt. Modeling's format and mutations do not change; intermediate commits are never visible in SQL before the commit. The existing journal sends both revisions to the sessions, which apply their ordinary catch-up and conflict rules. Publication and grants are unchanged.

The application takes the organization exclusively, then Collaboration serializes the room and validates the session before locking the process. A lease held by another tab forbids the restore. The four optimistic heads and idempotence prevent a silent overwrite; any refusal also cancels the backup copy. Subjects and targets must exist and be authorized now; no silent repair. No new service, collaboration protocol or global replacement of the ordinary save.
