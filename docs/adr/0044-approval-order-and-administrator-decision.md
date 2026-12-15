# ADR 0044 — Approval steps in parallel, decision by an administrator

11 December 2026 — decided by the owner for 1.1.0. Completes [ADR 0043](0043-published-version-and-single-draft.md).

## Context

A workflow of one to three steps is decided one step after another. The owner asked for two changes while testing 1.1:

- Some teams want several approvers to look at a proposal at the same time, for example quality, maintenance and the plant manager, without waiting for one another.
- An administrator answers for the instance. When a validator is away, or a step cannot be decided because of the separation rules, the administrator must be able to decide any step.

The test also showed that a validator who may not decide a step gets no explanation. The usual case is the default rule that one person does not decide two steps of the same round.

## Decision

- A workflow has an **order**: one step after another (the default) or **in parallel**. The choice is stored on `validation_workflows.parallel`, and a review round keeps the order it was submitted with (`process_reviews.parallel`), like its steps.
- In parallel, every step not approved yet in the round is open. Each validator decides the first open step they answer for. `process_reviews.stage` counts the approved steps, and the last approval publishes, as in order. A refusal on any step sends the proposal back to the draft.
- The validators of every open step are told at submission and see the proposal among the diagrams awaiting their decision. A step already told is not told again when another step is approved.
- An **administrator** (owner or admin of the organization) may decide any open step, whoever the step names and whatever the separation options. The decision is recorded under their name on that step and marked as taken by an administrator (`process_review_decisions.as_administrator`, `asAdministrator` in the progress and in the audit detail). A named administrator who may decide as a validator decides as a validator; on override they take an open step that names them before the first one. The proposal is not listed as awaiting their decision unless a step names them, so that administrators are not flooded.
- The progress of a round tells the reader whether they decide as an administrator (`asAdministrator`) and, for a named validator who may not decide, why (`refusal`): they wrote or submitted the version, they changed it during the round, or they already decided a step. In parallel, `decidingStage` says which step their decision would be about.

## Consequences

- Migration 009 adds the two columns and updates the SQL functions that decide who reads a proposal and who it waits for. Migration 010 adds the administrator mark on decisions.
- The orange mark on the validation stamp stays for the people a step names, not for every administrator.
- Separation of duties still binds every member who is not an administrator. An organization that wants it to bind everyone keeps a single owner and no other administrator.
