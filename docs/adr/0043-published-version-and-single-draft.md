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
- The proposal is the copy given to approval: a `process_versions` row with the `review` status, frozen at submission. A diagram has at most one, so the draft is in approval exactly while such a row exists. A refusal or a withdrawal puts it back to `draft`, with no `published_at`: it stays internal.
- The decisions of a round reuse the 1.0 review tables (`process_reviews`, `process_review_decisions`): the circuit snapshot, the round, the current stage and one row per decision with its step, actor, action and reason. The last refusal and its reason are read from the event journal.
- Backlog item 32 (changes during approval) adds the contributors of the round (`process_reviews.contributors`) and the `revise` event. A change of meaning freezes a new proposal and starts a new review row on it; the previous proposal stays as an internal copy with its decisions and events. No row is deleted or rewritten.
- Every table keeps forced row-level security on the organization, and any new table follows the same rule. The runtime role may insert rows and update only the state columns. It cannot delete copies, decisions or events.

### Lifecycle

```
In progress ──submit──▶ In approval ──last approval──▶ Published (new copy, previous one becomes history)
     ▲                      │
     └──── refusal/withdraw ┘
```

- **No circuit**: Publish freezes the draft as it is and publishes it. Requires the manage right, as in 1.0.
- **Circuit**: Submit for approval needs the edit right. It snapshots the circuit (steps, validators, `author_can_validate`, `multi_step_validator`) as 1.0 reviews do, and notifies the first step.
- **Submit** freezes an internal copy of the draft at its current revision: the proposal.
- **Approve** records the decision on the proposal. At the last step, that copy is published. A layout edit made during the approval stays in the draft, which goes back to in progress, ready for the next proposal.
- **Refuse**: takes the draft back to in progress with a reason, and notifies the authors.
- **Withdraw**: the author or a manager takes the draft back to in progress. The round ends without a decision.
- Submit and Publish refuse a draft identical to the version in force (`DRAFT_UNCHANGED`) and a draft already in approval (`DRAFT_IN_APPROVAL`).

### Changes during approval (backlog item 32)

- The draft stays editable during approval by the people who may write it, validators of the round included when they hold the edit right. Approval grants no write right.
- After each committed change to a draft in approval (document transaction, responsibilities, links, name, description or category), the Core compares the draft with the proposal in the same transaction.
- A **change of meaning** freezes the draft as the new proposal: the round starts again at the first step with the same frozen circuit and submitter, the approvals given on the previous proposal no longer count, the first step is notified again and the writer is recorded as a contributor. Both copies get a `revise` event. A **layout change** changes nothing in the approval; it stays in the draft.
- When the history is full (capacity of copies), the round goes on with the proposal as it is.
- The comparison is the server comparison of backlog item 31, keyed on stable element IDs:
  - meaning is labels, types, connection ends, properties, membership, responsibilities, links, name, description and category;
  - layout is position, size, waypoints and style, read from the generic document fields;
  - no Scalengi Modeling release is needed unless a notation keeps layout elsewhere.
- Separation of duties: when `author_can_validate` is off, the submitter and the contributors of the round cannot approve a step (`REVIEW_CONTRIBUTOR_CANNOT_VALIDATE`). A designated validator who became a contributor no longer counts as available, so the backup validator takes the step; the progress lists the contributors.

### Reading and rights

- Readers (View) see only the published version. A never-published diagram stays hidden from them, as in 1.0. The draft, its state and the comparison answer `403 PUBLISHED_VERSION_ONLY`.
- Authors (Edit, Manage) and the validators of the open round see the draft, its state, the progress and the comparison.
- Everyone opens a diagram on its published version, when there is one. For authors, the page asks for it with the request header `X-Scalengi-Reading: published`: the server then answers them as a reader (frozen copy, read-only, no live work). Edit opens the draft without the header. The header only narrows what a request reads; it never grants a right.
- Public links, diagram links and presentation mode keep pointing at the published version.

### Interface (owner review, 11 December 2026)

- Versions open from the reading toolbar, next to the RACI table, in a fixed right panel with no sub-views: the draft line and one compact row per version in force. It never lists the changes.
- Comparing splits the canvas in place, never in a dialog: the published version on the left, read-only and labelled, and on the right the draft, the proposal or an earlier version (`GET /processes/{id}/changes?version=`). The right panel lists the changes, and a click centres both sides. There is no change highlighting on the editing canvas, since it cannot show removals.
- A validator whose decision is awaited gets a Review the proposal button in the same toolbar: the approval workflow as one bubble per step, then the comparison, the reason, Send back and Approve.
- The organization always comes from the session. Every query filters by rights before paging, as everywhere else.

### Approval workflows and rights (owner review, 11 December 2026)

- A catalogue holds named workflows (one to three steps each, with designated and backup validators and the two separation options). One of them may be the catalogue's default; with none, the catalogue has no approval. In the Categories tab, each category follows the default, picks another workflow of the catalogue, or has none. Migration 005 adds `validation_workflows`, `catalog_validation.default_workflow_id` and `category_validation.workflow_id`; a missing category row means "follow the default", a row without a workflow means "none".
- `GET|PUT /catalogs/{id}/validation` carries `defaultWorkflowId`, `workflows` and `categories` (`{categoryId, workflowId|null}`). Workflow ids are chosen by the client; an id of another catalogue is refused with `409 VALIDATION_WORKFLOW_CONFLICT`. A workflow taken out of the list is deleted; rounds in progress keep their frozen steps.
- The reminder delay is removed: no reminder was ever sent.
- The single draft is shared. Edit opens the same draft for everyone, live; nobody creates a second one, and a change during approval updates that draft and restarts the round. The draft is shown only once it differs from the version in force.
- Submitting and withdrawing follow the right to edit the diagram; publishing without a workflow follows Manage; deciding follows the designation in the workflow, not an access role right. The former « Manage versions » right (`process.versions`, key unchanged) now only covers restoring an earlier version into the draft. It belongs to Manage by default; existing roles keep what they had.
- « Actif » and « Publié » are one status: the status `active` is labelled « Publié ». Without an approval workflow there is a single document: everyone reads what writers edit, and versions are only history (migration 006 makes readers see the current name and description too). Under a workflow, the diagram shows one badge at the top left, « Publié · n°N », « Brouillon » or « En validation », which writers use in reading mode to switch between the published version and the draft; editing always works on the draft. The browser keeps separate checkpoints for the published version and the draft.
- The draft's actions live in a validation menu (stamp button « Validation du schéma »), open above the toolbar in reading and edit modes like the shape library, and widenable: state, workflow chain, Compare or Review the proposal, Submit, Publish, Withdraw, and « Toutes les versions », which opens the side panel. The side panel only lists the versions in force; each row has a direct restore button (superseded below: a row opens its comparison, where the version is restored with a reason). Under a workflow, a restored version is submitted for approval at once; without one, the button is « Historique des versions », opens the list directly, and restoring applies to the single document. A decision waiting is shown by a dot on the stamp button; comparing from edit mode returns to reading first.

### API

- Removed: `GET|POST /processes/{id}/versions`, `GET /processes/{id}/versions/{version}`, `POST …/versions/{version}/transitions` and `POST …/versions/{version}/review`.
- Added:
  - `GET /processes/{id}/draft` returns the state, the round, the progress, the last refusal and the revisions;
  - `POST /processes/{id}/draft/submit`, `…/draft/withdraw` and `…/draft/publish`;
  - `POST /processes/{id}/draft/decisions` records an approval or a refusal;
  - `GET /processes/{id}/history` returns the versions in force, paged, and `GET /processes/{id}/history/{version}` returns one frozen copy;
  - `GET /processes/{id}/changes` returns the paged list of changes between the published version and the draft (backlog item 31); `?proposal=true` compares the proposal, `?version=<id>` an earlier version in force.
- Kept, under `/history/{version}`: restoring a version into the draft, with its preview, and the frozen links of an element. The restore still keeps an internal backup copy of the draft it replaces, never listed. It leaves the status of the diagram as it is, since the status follows the publication.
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
- Owner review, 2026-12-11 afternoon: the validation menu is compact. It shows the state and the chain as small numbered bubbles joined by arrows (who decides a step shows in a tooltip), and icon buttons: Submit, Publish, Review or Withdraw set apart on the left, then Compare and All versions. There is no close, widen or last-edit line. In the comparison, the decision (reason, Validate, Send back) sits above the list of changes. The versions panel is a compact table (number, from, to); opening a row compares it, and the restore (with a reason, submitted at once under a workflow) is offered from that comparison. Archiving drops the draft (a proposal is withdrawn and the document returns to the version in force), an archived diagram is read only for everyone, and only Manage brings it back.
- Owner review, 2026-12-11 evening: without a workflow, restoring a version publishes it at once and the new version in force records its source (`restored_from`, migration 007, shown as "from #n" in the versions table). Administrators remove a version from the history (`DELETE /processes/{id}/history/{version}`): the row stays for the audit trail (`removed_at`, `removed_by`), and neither the version in force, a proposal nor a version a public link shows is removed. The status badge shows the state only (Published, Draft, In approval), without the number.
- The comparison marks are Scalengi's, not the editor's: each changed shape gets a host decoration (a coloured frame and its label) drawn inside the canvas, so it scales with the zoom. The Modeling library stays a general editor and is not changed. The list of changes is a compact table with two columns, the change and the element; opening a row centres both sides on the element.
- Review of 2026-12-11 before release: a decision or a withdrawal carries the proposal id, refused with `DRAFT_STATE_CONFLICT` once another proposal replaced it (each proposal ends at the same state version); a state change applies only from the state read, so the second of two simultaneous decisions gets the same conflict. A restore during approval moves the proposal. Archiving withdraws a proposal even when its workflow was removed meanwhile, and an archived diagram takes no decision. A validator who only reads gets the proposal's changes, never the draft's or an older version's. A removed version is gone from every route (read, compare, restore, frozen links). Comparing the draft with the published version offers no action.
- Functional tests of 2026-12-11, by role on a fresh instance: a validator who only reads also reads the version in force while a proposal waits for them, since the review compares against it (nothing older, never the draft). Whether the draft differs from the version in force is decided on content (diagram, responsibilities, links and record) once the revision counters moved, so a write that changes nothing (archive then bring back, restoring the version in force) leaves no draft. Without a workflow, a restore publishes only for someone who may publish (Manage); for an editor it replaces the content. A stale decision keeps the review open on the new proposal. An archived diagram shows no draft banner or edit mode.
