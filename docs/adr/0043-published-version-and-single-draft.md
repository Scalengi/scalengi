# ADR 0043 — Published version, one draft, approvals on revisions

10 December 2026 — decided by the owner for 1.1.0. Supersedes the lifecycle part of [ADR 0015](0015-process-versions.md).

## Context

In 1.0 a diagram is versioned by hand. An author captures a frozen copy, and the copy goes through five statuses (draft, review, approved, published, archived). Any later edit blocks submission, approval and publication until a new capture is made. Business users capture again and again, cannot see what a proposal changes, and do not know who must act. The design note of backlog item 29 replaces this with the published version and one draft. Nobody runs Scalengi in production yet, so the old routes are removed without a deprecation period.

## Decision

### Model

- A diagram has at most one **published** version and one **draft**.
- The **draft** is the current collaborative document, with its responsibilities, links and metadata. There is no manual capture and no branch.
- The draft is **in progress** or **in approval**. A refusal takes it back to in progress and keeps the reason.
- The **published** version is a frozen copy in `process_versions`, as in 1.0. It is created when the draft is published.
- **History** lists the copies that were once in force, with their dates of entry into force and end of force. Copies that never came into force are not shown.
- Publishing makes the previous publication history in the same transaction, as superseding did in 1.0. There is still at most one publication per diagram.

### Storage

- `process_versions` keeps its frozen columns. A migration adds `published_at` and `superseded_at`. A copy is in force when `published_at` is set and `superseded_at` is not. It is history when both are set. A copy with no `published_at` is internal: it records a revision given to approval and is never listed.
- The `status` column and its five values stay for the existing rows only. No code path writes `draft`, `review` or `approved` any more.
- A new table `process_drafts` holds one row per diagram with an open proposal:
  - its state, `in_progress` or `in_approval`;
  - the round, the current stage and the circuit snapshot taken at submission;
  - who submitted it, the last refusal with its reason, and an optimistic `state_version`.
- A new table `process_draft_approvals` records each decision of the round:
  - the step, the actor, the action and the reason;
  - the internal frozen copy of the revision the decision was given on (document, responsibilities, links and metadata);
  - `cleared_at` and `cleared_reason`, set when a later change of meaning invalidates an approval. Rows are never deleted.
- A new table `process_draft_contributors` lists, per round, the accounts that made a change of meaning after submission. Separation of duties reads it.
- Every new table has forced row-level security on the organization, like the 1.0 tables. The runtime role may insert rows and update only the state columns. It cannot delete copies, decisions or events.

### Lifecycle

```
In progress ──submit──▶ In approval ──last approval──▶ Published (new copy, previous one becomes history)
     ▲                      │
     └──── refusal/withdraw ┘
```

- **No circuit**: Publish freezes the draft as it is and publishes it. Requires the manage right, as in 1.0.
- **Circuit**: Submit for approval needs the edit right. It snapshots the circuit (steps, validators, `author_can_validate`, `multi_step_validator`) as 1.0 reviews do, and notifies the first step.
- **Approve**: freezes an internal copy of the draft at its current revision and records the decision on that copy. At the last step, that copy is published. An edit made after the last approval stays in the draft, which goes back to in progress.
- **Refuse**: takes the draft back to in progress with a reason, and notifies the authors.
- **Withdraw**: the author or a manager takes the draft back to in progress. Approvals are cleared.

### Changes during approval

- The draft stays editable during approval, by its authors and by the validators of the round.
- After each committed revision of a draft in approval, the Core compares the draft with the copy of each valid approval. This is debounced per diagram and runs again before each decision and before publication.
- A **change of meaning** clears the approvals given before it, notifies those validators again and records the writer as a contributor of the round. A **layout change** clears nothing.
- The comparison is the server comparison of backlog item 31, keyed on stable element IDs:
  - meaning is labels, types, connection ends, properties, membership, responsibilities, links, name, description and category;
  - layout is position, size, waypoints and style, read from the generic document fields;
  - no Scalengi Modeling release is needed unless a notation keeps layout elsewhere.
- Separation of duties: when `author_can_validate` is off, the submitter and the contributors of the round cannot approve a step. The backup validator takes the step, and the progress says why.

### Reading and rights

- Readers (View) see only the published version. A never-published diagram stays hidden from them, as in 1.0. The draft, its state and the comparison answer `403 PUBLISHED_VERSION_ONLY`.
- Authors (Edit, Manage) and the validators of the open round see the draft, its state, the progress and the comparison.
- Public links, diagram links and presentation mode keep pointing at the published version.
- The organization always comes from the session. Every query filters by rights before paging, as everywhere else.

### API

- Removed: `GET|POST /processes/{id}/versions`, `GET /processes/{id}/versions/{version}`, `POST …/versions/{version}/transitions` and `POST …/versions/{version}/review`.
- Added:
  - `GET /processes/{id}/draft` returns the state, the round, the progress, the last refusal and the revisions;
  - `POST /processes/{id}/draft/submit`, `…/draft/withdraw` and `…/draft/publish`;
  - `POST /processes/{id}/draft/decisions` records an approval or a refusal;
  - `GET /processes/{id}/history` returns the versions in force, paged, and `GET /processes/{id}/history/{version}` returns one frozen copy;
  - `GET /processes/{id}/changes` returns the paged list of changes between the published version and the draft (backlog item 31).
- Kept: restoring a history version into the draft, with its preview. It no longer captures a backup copy, because the published version stays.
- Every write takes an expected `state_version` (optimistic) and a `requestId` (idempotence), as in 1.0.

### Existing data

One migration maps 1.0 rows without any heavy conversion:

- a `published` copy gets `published_at` from its publish event and stays in force;
- an `archived` copy that has a publish event gets `published_at` and `superseded_at` and becomes history;
- every other copy is kept and stays internal;
- open 1.0 reviews are closed. Every diagram starts with its draft in progress and no approval.
- `processes.status = 'review'` becomes `active` when a published copy exists, and `draft` otherwise.

The demo seed and the Codespaces quickstart are updated in the same change. The release upgrade test runs from 1.0.1.

## Consequences

- Authors no longer capture versions. The interface uses Publish, Submit for approval, Withdraw, Changes and History, and no Git words.
- One draft per diagram: parallel proposals are out of scope.
- The comparison becomes a server feature with its own size limit and paging. It is measured on a 500-element diagram before shipping.
- Rollback: the new columns and tables stay. Downgrading to 1.0.x is not supported once a 1.1 publication exists, as with any migration.
- Out of scope, unchanged from 1.0: votes, e-mail notifications beyond the existing in-app notices, and several drafts.
