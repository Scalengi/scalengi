# Feedback — public contract

[ADR 0025](../adr/0025-feedback-and-verbatims.md). Rust module `services/core-api/rust/modules/feedback/public.rs`, contracts `packages/contracts/src/feedback.ts`, web `apps/web/src/features/feedback/public.tsx`.

A thread carries the diagram, its optional element occurrence and its handling state; messages carry content, parent and a preserved author. The root and the thread share the same ID. Parent and target are immutable; an author can be deleted without deleting their messages. A missing occurrence leaves the thread visible to the diagram's readers, with its context kept; there is no automatic reattachment to the whole diagram. The displayed name is the snapshot taken when the message was posted, not a copy of the directory read each time.

Surface: a list filtered by catalog, diagram, element, global, status, highlighted, archived and text; a detail view paged by 50 messages, a list of 20 roots by default (100 at most), grouped counters without text; idempotent creation and reply through a message ID and a durable receipt, status votes, handling with an expected version, and deletion of one's own leaf messages only. The detail view also accepts the ID of a quoted reply and resolves its thread. Cursors are validated (date, UUID, scope) and tied to the filters or the current thread.

Authorized readers: post, reply and vote. Editors: classify. Diagram managers: classify, archive or unarchive, highlight. Checks and RLS are applied on the diagram, before totals, LIMIT and aggregates, under a runtime role that owns nothing. Catalog provides its public SQL projection `scalengi_process_feedback_context` and its moderation policy. Documents provides `feedback_target` / `existing_node_ids`. No access to private repositories.

Badge counter: roots of the diagram or element, archives included. Organization list: archives excluded by default. Reply counter: all descendants, everywhere. Read rights never grant the right to change the drawing. The preserved name and the text remain private business data, never notification or log payloads.

Feedback analysis (page `#feedback-analysis`, module `feedback/analyses.rs`): recipe version 2, source `feedback`, view type `verbatim-cloud`. The `/feedback-reports` routes apply their own ownership, visibility and version rules. A recipe holds neither messages nor delegated access; the projection is read again under current rights. Unit weight, empty team, sentiment "Not specified", category taken from the authorized catalog. Active roots by default; replies, period and archives on request. Refused beyond 500 messages or 1 MB of text. A quote opens the shared panel by its ID.

The web layer exposes the table, the diagram and element panel, the thread, the home view and a badge store per occurrence. Visible surfaces revalidate together every five seconds; a local mutation invalidates at once. AbortSignal and the ApiClient scope discard answers from a previous organization. A revalidation error hides the previous result. Mentions stay plain text; no notification or persistent draft is claimed.

SQL performance: the set of readable diagrams is evaluated inside the transaction through the filtered public view, then applied to the restrictive policies. No authorization result is stored or shared between users. The paged selection is materialized after rights filtering, before only the returned roots are enriched. Correlated lateral lookups on messages avoid quadratic joins when PostgreSQL statistics are stale. [Reproducible measurements](../performance/feedback-2026-10-19.json).

Comments are added from the dedicated toolbar and the element badges, in reading mode.
