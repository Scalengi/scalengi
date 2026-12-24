# ADR 0053 — Proof that the logs were not altered

22 December 2026 — accepted, first part of backlog item #69.

## Context

The security log of the instance (ADR 0046) and the audit log of each organization (ADR 0039, ADR 0047) are append-only for the application: its database role can neither change nor delete an event. Whoever holds the database itself can. An organization that has its tools reviewed asks for two things: to see that an event was changed, and to have a copy that the server administrator cannot rewrite.

## Decision

- **One chain per log.** The security log has one chain, the audit log one per organization. A **seal** holds the SHA-256 fingerprint of an event and `SHA-256(previous hash || fingerprint)`. Changing, removing or inserting an event breaks the chain at that place. Core migration 024, identity migration 005.
- **Sealed after the write, not during.** A background task seals the committed events every ten seconds. Computing the chain in the transaction of the change would make every write of an organization wait for the previous one. A change made directly in the database within those few seconds is not seen.
- **What the fingerprint covers.** Every column of the event, nulls left out, in the canonical text of `jsonb`, with the instant in microseconds. A nullable column added later leaves the earlier fingerprints valid; renaming or removing a column, or changing the type of one, needs a new decision.
- **Who writes the seals.** Only two functions of the schema owner, without argument. The application role can run them, and has no right on the seals.
- **Retention.** Removing an expired event keeps its seal, without any personal data. Once all the events at the start of the chain are gone, their seals are removed too and the chain records the last one as its starting point. The check still covers everything that is kept.
- **The check is an operator command**, run with the migration role: `scalengi-core-api verify-audit` and `scalengi-identity-api verify-journal`. It computes the fingerprints itself, without the functions stored in the database, names the first broken event of each chain and exits with 1.
- **A copy outside the instance is the real proof.** Someone who owns the database can recompute a whole chain. The head of each chain (its number and hash) is therefore written to the container output at start and every hour. Given back to the command with `--anchor`, it shows that the chain was rebuilt.
- **Stable output.** Security events and chain heads use the log target `scalengi_security`, always on unless `RUST_LOG` names that target, in a documented JSON format (`format: 1`) that only gains fields. As before, it holds no name, e-mail or client address.

## Consequences

- Events that existed before the upgrade are sealed at the first start: the chain proves they did not change since the upgrade, not before.
- A seal costs about 200 bytes per event, freed with the retention.
- No key signs the chain: a key kept on the same server would protect only against someone who has the database and not the server. The copied head covers both.
- Restoring an old backup makes a more recent copied head fail. That is expected: the events in between are really gone.

## Verification

`python3 scripts/test-identity.py` changes, removes and forges events of the security log and checks what the command names. `services/core-api/tests/integration/audit-chain.test.ts` does the same for the audit log through the real binary, with the retention and a rebuilt chain.
