# ADR 0047 — Every write leaves an audit event

18 December 2026 — accepted, requested by the owner for the release after 1.2 (backlog #67).

## Context

The audit log of an organization (ADR 0039) is written by each use case in the transaction of its change. Nothing checked that a new use case wrote one: a diagram added to an entry, a hierarchy import and the export of the inventories left no event. Several events said that something changed without saying what, and the log could only be filtered by text and family.

## Decision

- **Guard.** After a write operation succeeds and before its transaction commits, the Core checks that the transaction wrote an event, or said on purpose that nothing changed (`audit_unchanged`: a retry answered from its receipt, the check step of a change the identity service applies next, a save identical to what is stored). A transaction that wrote or locked rows otherwise fails with `AUDIT_MISSING` and the name of the operation in the log. The check runs in debug builds, which every test uses; a release build does not pay for it.
- **Exceptions**, listed with their reason in `Operation::unaudited`: live editing (join, presence, leave, resume, commits, whose history keeps every change and its author) and personal choices (favourites, votes on a message, notifications read).
- **What changed.** An update names the fields whose value changed, before and after, and nothing else. The order of categories and the rank of a diagram are recorded the same way.
- **Data that leaves the instance.** An export built by the server writes an event with its format and size: the audit log export and the export of the inventories.
- **Filters.** The list and its export take the same filters, combined: text, family, member, and a period (first instant included, last excluded). The export trace names the filters used.
- **Words.** A unit test of the web application reads the codes written by the Rust sources and checks that each has a label in French, English and Spanish.

## Consequences

- A forgotten event is found by the integration tests, provided a test runs the operation. An operation that no test runs is not checked.
- The member filter uses the existing index of the organization's events; a trail is bounded by its retention. An index on the member can be added later if a large instance needs it.
- No migration: the table and its rights do not change.

## Verification

`services/core-api/tests/integration/audit.test.ts` covers the filters and the export, and every integration test runs under the guard. `apps/web/tests/audit-actions.test.ts` checks the labels of the codes.
