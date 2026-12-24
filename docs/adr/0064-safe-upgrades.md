# ADR 0064 — An upgrade changes everything or nothing, after a backup

23 December 2026 — accepted.

## Context

Each Core migration committed on its own. When one stopped, for a full disk or because migration 020 found links that disagree, the previous ones stayed: no row was lost, but the old version refuses a schema it does not know, and the new one could not start. The installation was down until somebody fixed the cause or restored a backup, which nothing had taken for them.

An installation whose database volume disappeared started on an empty database, without a word.

## Decision

- **One transaction for the missing Core migrations.** The files do not change, and neither do their checksums: the command removes their `BEGIN;` and `COMMIT;` and commits once. Between two files it checks the deferred constraints and resets the settings that a file may change, as a commit did. A migration that cannot run in a transaction (`CREATE INDEX CONCURRENTLY`) is not possible, as before.
- **Core first, then identity**, in Compose. Two databases cannot share a transaction. The Core migrations carry the data checks, so they are the ones that may refuse; identity is not touched when they do.
- **A backup first**, by a one-shot service that uses the PostgreSQL image already present. It decides from the version and from the last migrations applied, not from a guess: a restart costs nothing. No backup, no upgrade. The copies and the restore command are described in [Upgrade](../operations/upgrade.md).
- **An empty database in an old installation stops the start.** The secrets are generated seconds before the database, and each start is noted next to the copies: their age tells a first start from a lost volume, also with the production file, which keeps its secrets elsewhere. A loss in the first hour, before the first start with the production file, or a renamed project still looks like a new installation.

## Consequences

- If identity fails after the Core, the previous version cannot start: retry, or restore. A retry makes no copy, so that the one from before the upgrade is not pushed out.
- Locks last for the whole upgrade instead of one migration at a time. The services are stopped then, so nobody waits.
- The copy needs the space of a compressed dump, five times at most, on the same disk by default.
- On Kubernetes, the migrations stay init containers of each service (ADR 0059): identity may be upgraded when the Core refuses, and the backup stays the operator's.
- Each new migration changes `SCALENGI_SCHEMA` in both Compose files; a test compares it with the manifest.
