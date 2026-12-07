# ADR 0023 — Business cases and transaction journal

15 October 2026. Status: accepted for increment 30 requested by the owner. The requested tokens follow a case; they are separate from the ingestion credentials of increment 29.

> **6 December 2026**: case tracking is not part of Scalengi 1.0.0. Its module, routes and tables were removed before the release; this record is kept for history.

## Decision

A `cases` module in the existing Rust Core, platform contracts and a Web feature integrated into the diagram. No new service, repository or runtime dependency. PostgreSQL keeps the position, the optimistic version and the command event/receipt together. Redis holds no case state. A future ClickHouse adapter will replicate durable events; it will not decide whether a transition succeeds.

An immutable path revision, shared by the cases, captures the diagram's non-container nodes and links. A case starts on the current revision, explicitly confirmed, then follows that revision even if the drawing changes. Changing a case modifies neither the drawing nor a numeric variable. WIP counters are computed from the active positions, with no counter variable to configure. Deleting a process that has a case is refused, to preserve traceability.

The first path reproduces the historical single-position token: start, advance, finish, cancel and view history. The start and a single successor are inferred; a branch is chosen explicitly. Links give path suggestions and are not a BPMN interpreter. An explicit deviation requires a justification. Early completion and cancellation are justified; events are ordered by version and timestamped by the server. Time in a step means time spent there, not proof of actual work or waiting. No simulation, parallel tasks, cross-process transfer or historical import is announced in this increment; their contract must be explicit before any extension.

## Actors, data and threats

A validated human session, the organization from the context, and process read/edit rights re-evaluated in each transaction. Existing CSRF/Origin checks for commands. Numeric keys are not implicitly extended to cases. Reference and comment are private business data: no raw application log and no public sharing. Forced RLS with membership and process right, no new SECURITY DEFINER. Events and revisions are immutable under the runtime role.

Lock order: shared organization → process → case. Localized commands take no exclusive organization lock; the per-process quota is checked under its write lock. The existing exclusive organizational revocation is kept. A stable command UUID, a canonical fingerprint and the stored response allow a retry after a timeout or restart; rights are checked before the receipt is returned. A version conflict, or reuse of a UUID with another intent, is refused. References are unique per process, case-insensitively. Responses and searches are paginated and parameters bounded; 10,000 cases per process and 10,000 events per case in this first step, with no silent pruning.

## Expected evidence

Isolation between organizations and processes, read-only access and RLS, CSRF, concurrency and durable retry, deviations and branches, completion and cancellation, a diagram edited or restored without rewriting history, exact pagination and WIP, PostgreSQL restore and a light/dark/mobile browser recipe. Results and limits are recorded with increment 30; no overall superiority over another platform and no production capacity is claimed without measurement.
