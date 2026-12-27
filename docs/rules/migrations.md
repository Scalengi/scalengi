# Rules: migrations

Read this before touching `db/`, `services/identity-api/migrations` or a stored format. Background: [migrations](../operations/migrations-and-logs.md), [upgrades](../operations/upgrade.md), [ADR 0064](../adr/0064-safe-upgrades.md).

| Rule | Why | Checked by |
| --- | --- | --- |
| A merged migration is never edited, renamed or removed. Add a new one. | Installations have applied it and compare its fingerprint: they would refuse to start. | `scripts/guard.py`, `check-migrations.py --base`, in the hook and the CI |
| A migration never assumes an empty database. | It runs on years of somebody's work, and may follow several skipped releases. | `scripts/test-upgrade.py`, at the release |
| When existing rows do not fit the new rule, stop and name them. Never drop or guess. | A stopped upgrade can be retried; lost data cannot. | review |
| No `CREATE INDEX CONCURRENTLY`, nor anything else that refuses a transaction. | All missing Core migrations run in one, so an upgrade changes everything or nothing. | the migration recipe |
| A new organization table comes with its forced row-level security and its grants. | The runtime role owns nothing; without a policy, organizations would share the table. | review |
| The number is the next free one on `main` when the pull request merges. | Two branches often pick the same one: the second renumbers. | `check-migrations.py` |

## A Core migration, file by file

1. `db/migrations/NNN-name.sql`, wrapped in `BEGIN;` and `COMMIT;`.
2. Its entry and SHA-256 in `db/manifest.json`.
3. Its mount in `deploy/compose.database.yml` and its line in `deploy/init-migration-checksums.sql`.
4. `SCALENGI_SCHEMA` in `compose.yml` and `deploy/compose.production.yml`.
5. `make check`, then `python3 scripts/test-workspace.py --base`.

## Tests that go with it

Fill the tables with rows written by the previous release, including the awkward ones (empty, duplicate, inconsistent), apply the migration, and check that every row is there with its value. If an operator has something to do, say it in `CHANGELOG.md` and in [Upgrade](../operations/upgrade.md).
