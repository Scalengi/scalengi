# ADR 0015 — Frozen copies and the process version lifecycle

11 October 2026, first integration authorized by the owner.

**Lifecycle superseded by [ADR 0043](0043-published-version-and-single-draft.md)** in 1.1.0: one draft and the published version replace manual capture and the five statuses. Frozen copies, append-only history and the rights on them stay as described here.

Documents owns the immutable native copies and the history of their states in PostgreSQL. Catalog exposes the ability to manage the process and its public entry; Documents reads no private Catalog table. The application layer orchestrates capture and transitions within the existing organization transaction. No new service boundary and no change to the collaboration protocol.

Lifecycle: draft → review → approved → published → archived. A refusal with a reason: review → draft. Archiving with a reason is possible from any non-archived state, to withdraw a candidate or a publication. Publishing atomically archives the previous publication of the same process, while keeping its evidence. The native copy and the captured entry are immutable, even as a draft: that draft represents a saved version, and the editable work remains the current collaborative document. A change since capture is shown and blocks submission, approval and publication; a new capture keeps the previous one in the history.

Creation and submission: edit right on the process. Approval, refusal, publication and archiving: current manage capability. Viewing and exporting history: current read right on the process, including after publication; no implicit public publication. Authors are referenced by UUID, without exposing e-mail or session. Append-only history, optimistic number and state, unique publication and capture idempotence by `requestId`. The runtime role can neither modify nor delete copies and events; deleting a process that contains versions is refused.

The five chosen statuses do not replace the historical business statuses. No vote, RACI, e-mail notification, separation-of-duties rules, destructive restore or configurable circuit in this step. Rollback: keep the new tables and their copies; do not downgrade the application by allowing versioned processes to be deleted.
