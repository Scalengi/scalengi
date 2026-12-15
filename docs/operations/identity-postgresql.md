# Run the identity database

The identity service (Rust, `services/identity-api`) uses its own PostgreSQL database, separate from the Core database. For a production install, follow [Production](production.md); this page explains how the identity database works.

## Roles

The `identity_app` role has DML only on accounts, OIDC identities, settings and sessions, only appends to and reads the security log, and reads schema versions. The Core role has no access to this database. Never point test scripts at a development or production database.

## First administrator of a new install

The first administrator is created with `scalengi-identity-api create-admin --email <address>` inside the identity container; see [Production](production.md#first-administrator).

## Schema

`python3 scripts/migrate-identity.py` (or the `identity-migrate` service of the production Compose file) applies or verifies the versioned schema, under an operator lock and with a checksum check. The runtime never migrates at startup and refuses to start on an older schema.

## Development

`scripts/prepare-identity-database.py` prepares local credentials in `.tools/identity-postgres.env`, then `scripts/dev-identity.py` starts the service. These files and any backups are ignored and private: never publish them.

## Backup and restore

Stop both writers (Core and identity), then back up both databases for the same write-free interval. Locally, `SCALENGI_BACKUP_IDENTITY_POSTGRES=true python3 scripts/backup-workspace-local.py` writes `workspace.dump`, `identity.dump` and their checksums.

Restore into **two new databases** with the operator roles, keep traffic closed, reapply the canonical grants and check versions and checksums. Dumps use `--no-owner --no-privileges`: never run a runtime with the role that just restored. Before reopening, delete the restored `tower_sessions` and, on the Core side, `modeling_sessions` (the delete cascades to locks). Account, document, revision and receipt UUIDs and `session_version` are preserved; everyone signs in again. Test membership, isolation, editing and sign-out before opening.

Revoke restored public links before opening, following [the restore procedure](production.md#back-up-and-restore). This prevents a token revoked after the backup date from coming back.

The automated test restores a throwaway database with pg_dump/pg_restore and compares UUIDs, hashes, OIDC links and settings; it checks session bytes and then their invalidation.
