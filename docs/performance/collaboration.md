# Collaboration performance

**Collaboration is tested functionally; its production capacity is not certified.** This page records the design choices that came out of load diagnostics, the measurements kept in this folder and how to replay them.

## Design kept

- PostgreSQL stays the durable authority: element occurrences, links, revisions, receipts and lock tokens.
- One room per organization and document, with broadcast on change. A single room manager per instance coalesces the latest cursor and preview and emits bounded deltas; the stream carries a heartbeat and the full state on reconnection.
- Temporary state (presence, previews, rate counters) lives in the memory of the Core process ([ADR 0042](../adr/0042-single-core-process.md)). It holds only the latest cursors and never replaces the commit journal.
- Ordinary transactions take a shared organization lock; only member and rights changes take the exclusive one. Selection and commit are serialized per document, with tokens checked inside the transaction.
- A cursor alone never reloads the document; a selection change uses a minimal projection of its dependencies; a preview is checked against its targets and current leases. No cache grants a right or saves a commit without a server check.
- Backpressure, coalescing, quotas per identity and room, one periodic rights check per session and purge of expired sessions.

The caps (100 editors per document, 200 streams per API) are protections, **not a demonstrated capacity**.

## Measurements

| File | Content |
| --- | --- |
| [collaboration-2026-10-09.json](collaboration-2026-10-09.json) | First diagnostic on a throwaway PostgreSQL, before the room relay: idle and cursor scenarios, 8 to 80 accounts, 0 or 1,000 nodes. It showed the costs that led to the design above (polling per connection, full reloads for cursors, organization-wide exclusive lock). |
| [collaboration-concurrency-2026-10-10.json](collaboration-concurrency-2026-10-10.json) | Concurrent selections and commits. |

These short samples diagnose a cost; they certify neither a number of active users nor thousands of connections. They exclude a real identity provider, several machines, proxy and TLS, WAN latency, browser rendering, long runs and large reader rooms.

Target for a reference infrastructure: 12.5 updates per second per account with 32 accounts on 1,000 nodes, HTTP p95 under 100 ms. This is a local objective, not a commercial commitment.

## Replay the diagnostic

From the repository root, with the pinned Node and pnpm and the workspaces built. The Compose project below is throwaway; check that port 5458 is free. The runner requires `SCALENGI_DISPOSABLE_BENCHMARK=yes` and loopback URLs; this guard does not replace checking the target project and volume.

```sh
pnpm build
docker compose --env-file .tools/postgres.env -f deploy/compose.database.yml -p scalengi-collab-audit up -d --wait
SCALENGI_DISPOSABLE_BENCHMARK=yes BENCHMARK_OUTPUT=/tmp/scalengi-collaboration-benchmark.json python3 scripts/test-workspace.py --benchmark
docker compose --env-file .tools/postgres.env -f deploy/compose.database.yml -p scalengi-collab-audit down -v
```

The test cleans only its own fixture UUIDs. Removing the volume above affects only the named throwaway project. No unstable timing threshold is used as a CI gate. The protocol is the one of [ADR 0006](../adr/0006-multi-account-collaboration.md); a storage or protocol change must update that ADR and its evidence.
