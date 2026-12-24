# Upgrading an instance

When a new release is published, members who have the "See available updates" right (administrators, and any role given it) see a notification in the navigation bell. Settings → General → Updates shows the installed version and the latest known version.

## Procedure

1. Read the release notes, in particular the **Operator action** and **Contract change** lines.
2. Back up both databases ([back up and restore](production.md#back-up-and-restore)). With the root `compose.yml`, the README gives the four commands: two `pg_dump` and the two encryption keys.
3. Set `SCALENGI_VERSION` to the new version in the environment file, then run the same `docker compose … up -d --wait` command as for the installation. With the root `compose.yml`, download the new release's `compose.yml` instead, then `docker compose pull && docker compose up -d`. The `core-migrate` and `identity-migrate` services apply the new schemas with the migrator roles before the services restart ([production](production.md#upgrade)). Outside Compose, run `scalengi-core-api migrate` and `scalengi-identity-api migrate` with the migration URLs first ([migrations](migrations-and-logs.md)).
4. Check that the stack is healthy, then sign in and open a diagram.
5. The notification disappears by itself: the Core shows a release only if it is newer than the installed version.

## Upgrading to 1.1.1

With the root `compose.yml`, 1.1.1 opens Scalengi to the network, in plain HTTP; earlier releases answered only on the machine itself. To keep it there, write `SCALENGI_LISTEN=127.0.0.1` in the `.env` file next to `compose.yml` before `docker compose up -d`. To turn HTTPS on, set `SCALENGI_DOMAIN` ([README](../../README.md#https-in-one-line)). `deploy/compose.production.yml` does not change.

## Upgrading to the release with two-way relations (migration 020)

Migration 020 stores each link between inventory objects once. It first checks that the two copies kept so far agree; if they do not, it stops and names the objects. No migration of the upgrade is then applied, so the previous version starts again with its own `compose.yml` or `SCALENGI_VERSION`. Once it is applied, going back means restoring the backup taken before the upgrade. Then open Settings → Metamodel → Relations and complete the relations marked *To complete* with their text in the other direction.

## Skipping versions

You can go straight from any release to a later one, for example from 1.0.0 to 1.10.0. Migrations are numbered and the migration services apply every one you are missing, in order, exactly as if you had installed each release in turn: there is a single path for the schema. Before applying anything, they check the fingerprint of every migration already applied. All the missing Core migrations run in one transaction, then the identity migrations in another. If a Core migration fails, the databases stay as they were: start the previous version again, or fix the cause and retry. If an identity migration fails, the Core schema is already the new one: fix the cause and retry, or restore the backup. On Kubernetes the two services migrate side by side: go back by restoring your backup ([ADR 0064](../adr/0064-safe-upgrades.md)).

Rolling back after a migration means restoring the backup. An older image refuses to start on a schema it does not know, instead of running against it.

## The backup before each upgrade

With both Compose files, the one-shot `backup` service runs before the migrations. When the version or the schema changes, it copies both databases and, with the root `compose.yml`, the two encryption keys. It keeps the last five copies. If the copy fails, for example on a full disk, the upgrade stops before touching the data. If the Core is upgraded and the identity migration then fails, starting again makes no new copy: the one from before the upgrade stays.

```bash
docker compose run --rm backup list             # the copies kept
docker compose run --rm backup now              # a copy on request
docker compose stop core identity
docker compose run --rm backup restore <name>   # puts a copy back
```

`restore` first copies the current state, then replaces both databases, closes the sessions and revokes every public link and every OData token, even those that were still valid: create them again, and put the new tokens in the tools that read the feed. Then start the version that made the copy: its `compose.yml`, or `SCALENGI_VERSION`. Work done since the copy is not in it, and neither are the security changes: deactivate again the members, and remove again the rights, that were withdrawn since.

The copies hold every account, secret and diagram, and they are on the same machine: a lost disk loses them too, and `docker compose down -v` deletes them. `SCALENGI_BACKUP_DIR=/srv/scalengi-backups` writes them to a folder instead of the `backups` volume; copy that folder to another machine, encrypted. `SCALENGI_BACKUP=off` skips the copy, if you take your own. With `deploy/compose.production.yml`, the two keys stay in your environment file: keep it with the copies. Without `SCALENGI_CONNECTOR_KEY`, the OData passwords must be entered again. Without `SCALENGI_AUTH_ENCRYPTION_KEY`, the codes of the authenticator applications no longer work: people use a recovery code, or an administrator resets their account.

The same service refuses to start on an empty database when the installation is more than an hour old: the database volume was lost. Put the volume or a copy back. To start from nothing on purpose, set `SCALENGI_NEW_DATABASE=true` once. It cannot tell a lost database from a new installation, and Scalengi then starts empty:

- during the first hour;
- with `deploy/compose.production.yml`, until this version has started once, because nothing dates the installation before;
- when the Compose project is renamed, because every volume is then new, unless `SCALENGI_BACKUP_DIR` is a folder. The data is still in the volumes of the former name.

## Release checks

The Core queries the repository's public releases API every 12 hours, without sending any instance data ([ADR 0037](../adr/0037-version-checks.md)).

| Variable | Default | Role |
| --- | --- | --- |
| `SCALENGI_UPDATE_CHECK` | `true` (`false` under `NODE_ENV=test`) | `false` stops every call: offline instance or closed outbound network. |
| `SCALENGI_UPDATE_REPOSITORY` | `Scalengi/scalengi` | The `owner/name` repository that publishes the releases. |
| `SCALENGI_UPDATE_API_URL` | `https://api.github.com` | Origin of the releases API; HTTPS in production. |
| `SCALENGI_UPDATE_CHECK_HOURS` | `12` | Interval between two checks, from 1 to 168 hours. |
| `SCALENGI_UPDATE_GUIDE_URL` | this page in the repository | The notification's "Upgrade procedure" link. |

Without access to the API, the check fails silently (one log line) and the state shows the last successful check; the rest of the application is not affected.
