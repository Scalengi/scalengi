# ADR 0020 — Business variables, telemetry and optional history

13 October 2026. **Status: partly implemented for 27a/b; completed on 15 October by [ADR 0021](0021-telemetry-package-and-projections.md) for the private package and projections. Streams, history and collectors remain proposed.** Confirmed product priority: business indicators on diagrams and reports; tiers of 100, then 1,000 active variables. The number of users and the real frequency are not fixed yet.

## Context

F42–F46 are preparatory in the rewrite. The historical code separates Supabase/Node configuration, collectors, a Rust engine, Redis, ClickHouse and the interface. It carries risks of double ingestion, lost buffers, tenant broadcasts bypassing subscription scope, duplicated bindings, and a current state replaced by a late measurement. See the sourced analysis.

The current platform already has identity, authorization, PostgreSQL, Redis, contracts, SSE streams and Modeling rendering extensions. Rust remains mandatory for server runtimes (ADR 0007/0008). A new standalone application, or one service per box, would not meet the lightness goal.

## Recommended direction

1. A platform Telemetry domain owns definitions, current values, bindings and time policies. Its boundaries are explicit; its ingestion is not coupled to drawing transactions.
2. Core/PostgreSQL owns rights, configuration, commands and the last durable business value. Producers are limited source identities; user sessions are not used as sensor credentials.
3. Historized measurements go through a durable journal before acceptance. The worker acknowledges after successful storage, keeps IDs and batches across retries and applies backpressure and quotas. A current value alone does not promise that intermediate states are recorded.
4. Redis carries rebuildable cache and notifications. ClickHouse carries observations and aggregates through an optional adapter. History being unavailable does not block drawing, accounts or inventories; ingestion and historical reads report their real state.
5. The client receives authorized, grouped snapshots and diffs, with a scoped store and targeted notifications. Live data does not rewrite the Modeling document or the Inventory objects.
6. Modeling receives values through its public decorations and slots. Views receives a validated time projection, with explicit source, period and aggregate and recipe compatibility. A renderer never holds rights or secrets.

## Packaging and deployment

Change of 15 October: the owner explicitly asks for a standalone private repository. [ADR 0021](0021-telemetry-package-and-projections.md) replaces the initial criterion of waiting for a second executable: a published alpha.2 package, a Rust kernel and TypeScript exports actually consumed, with rights and persistence kept in the host. The following paragraphs keep the initial recommendation of 13 October.

Start with a Rust module and a client feature in the existing private repository. Contracts stay in `packages/contracts`; avoid competing schemas. A private Rust crate carries the shared invariants as soon as a real second executable consumes them. A small versioned client package can be extracted once reuse by its consumers is proven.

Any exports separate data logic, React hooks and widgets loaded on demand. No industrial client, historical driver, login, shell or browser database in the light entry. No new empty package or implementation folder in this step.

A separate worker or agent will be justified by independent collection, control of destinations, industrial dependencies, failure isolation or measured contention. The first business increment uses the modular Core. Every future executable, crate or component must have its real checks, boundaries and packaging registered before activation.

## Invariants and guarantees

- The organization identity is obtained from the server context; authorization on the variable and on the display context, revalidation and revocation of streams; sharing a recipe grants no right.
- Typed, versioned observations, with unit and quality, separate observed and received times, a stable ID, and a defined origin and order. Invalid timestamps are refused; an old measurement does not arbitrarily replace the current head.
- Versioned source, definition and binding. Aggregation rules distinguish gauge, counter, state and event; missing data does not become zero.
- At-least-once delivery with idempotent processing in the tested contract; no general "exactly once" promise. Application deduplication and the sink are tested together, with explicit retention and retry horizons.
- Concurrency, message size, memory in bytes and pending storage are bounded. Errors come before acceptance when a capacity is reached.
- Server secrets are referenced and rotatable; no arbitrary scripts; no raw payload or sensitive value in the logs. Collection destinations are explicitly allowed.
- UI frames may coalesce the last value according to a presentation cadence; the required history and the transitions and alerts are not cut by this optimization.
- History, replay and simulation are separate contexts; charts and exports identify cutoff, versions, quality and completeness.

## Options compared

| Option | Advantage | Cost / verdict |
| --- | --- | --- |
| Put everything in the Modeling/Views components | Immediate access to rendering | Duplication, heavy dependencies and the wrong owner for rights and data; rejected |
| New standalone application with identity and storage | Apparent independence | Extra integration and operations; rejected for this need |
| Platform module, light client, optional history | Reuses the foundations, progressive cost | Recommended direction for business indicators |
| Full independent service from the start | Immediate isolation | Useful for intensive collection, to be justified by a workload and measurements |

## Consequences and criteria

The first implementation, 27a, is tested and active locally (migration 012, on the development copy only). The rest remains preparatory. No migration of historical data and no ClickHouse installation for this decision. Prepare variables, values and bindings, then consumers, then history and collection, and WIP/tokens; plan 27 details the exit criteria.

Validate 100, then 1,000 variables, a nominal load of 0.1 Hz and a stress load of 1 Hz, a separate number of readers, CPU, RSS, latencies and browser cost. The initial thresholds are targets, not achieved performance. ClickHouse version and deduplication settings are pinned and tested: the guarantees in the current documentation are not automatically those of the historical 24.12 server.

Promotion requires isolation, revocation of an active stream, restart, retry after an ambiguous result, late events, restore and cutoffs, and proof that no measurement changes the graphic revision. Any future change of queue, transport or data owner completes this ADR before activation.
