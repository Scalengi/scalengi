# ADR 0028 — Durable observations and time context

4 November 2026. Integration requested by the owner after the Telemetry audit.

The Core stores numeric observations in a transactional PostgreSQL journal before responding, together with the current head and the receipts. Late observations enrich the journal without moving the head backwards. A closed association stays viewable during its effective period; definitions have immutable revisions. The migration keeps the available heads and marks them as an initial carry-over: it does not invent earlier observations. The original revision is kept even if its definition has disappeared; its metadata is then null.

The organization and rights always come from the platform. Historical reads require current rights on the variable and, for a context, on the target. Producer credentials grant no read route. Historical data is subject to RLS, like current values. Explicitly deleting a variable erases its observations and revisions; deleting an occurrence only closes its association. Binding history carries no value of a hidden variable.

An organization's observation writes are ordered under the lock of a durable counter before a sequence is allocated. The read cutoff therefore designates a committed prefix, with no event from a still-open transaction below that cutoff. Initial limit: one million observations kept per organization; atomic refusal when full, no implicit purge. This capacity is not an industrial throughput commitment. The journal will be purged in favour of ClickHouse only after catch-up, reads and backups have been qualified.

Telemetry remains a standalone private package; the Core keeps authentication, transactions, associations and the composition of projections. The ClickHouse adapter and generic time rules belong to the package's server-side evolution. Official archives stay distinct from local candidates. Extracting a library imposes no new service.

Replay is a read, never a restore. A first read of measurements on a chosen diagram must state its revision and coverage; the workflow as it was additionally requires a historical native snapshot and the case events. No live value replaces a historical gap. Steps and evidence are tracked with increment 44.

The optional alpha.3 connection uses a worker inside the Core process, with a dedicated PostgreSQL role without an Actor and separate policies and grants. Migration 018 adds checkpoints and durable erasure requests. The destination's fingerprint prevents instances sharing a checkpoint from using different archives. The worker and variable deletion coordinate under a lock; erasures come before new batches, the sink must succeed before progress, and retries are identical after a lost acknowledgement.

Series use the archive only when coverage up to the cutoff is established. While the journal is kept, the page's ordered identities are checked against it. On failure or an inconsistent copy: read from the journal with an "archive unavailable" state, and no live substitute value. No purge is enabled. A restore requires stopping the workers, an empty destination and invalidating the checkpoints before resuming; the procedure and recipe are in the operator guide.

UI addendum of 5 November: the Core composes the historical tracking panel under the diagram through Modeling's public APIs. A period-context endpoint discovers the associations closed within the window without providing a live value. It keeps the same rights and storage boundaries and the common cutoff between the curve and the time decorations. Viewing stays distinct from restoring the drawing or the tokens.
