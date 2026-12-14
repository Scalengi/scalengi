# Upgrading an instance

When a new release is published, members who have the "See available updates" right (administrators, and any role given it) see a notification in the navigation bell. Settings → General → Updates shows the installed version and the latest known version.

## Procedure

1. Read the release notes, in particular the **Operator action** and **Contract change** lines.
2. Back up both databases ([back up and restore](production.md#back-up-and-restore)). With the root `compose.yml`, the README gives the three commands: two `pg_dump` and the connector key.
3. Set `SCALENGI_VERSION` to the new version in the environment file, then run the same `docker compose … up -d --wait` command as for the installation. With the root `compose.yml`, download the new release's `compose.yml` instead, then `docker compose pull && docker compose up -d`. The `core-migrate` and `identity-migrate` services apply the new schemas with the migrator roles before the services restart ([production](production.md#upgrade)). Outside Compose, run `scalengi-core-api migrate` and `scalengi-identity-api migrate` with the migration URLs first ([migrations](migrations-and-logs.md)).
4. Check that the stack is healthy, then sign in and open a diagram.
5. The notification disappears by itself: the Core shows a release only if it is newer than the installed version.

## Upgrading to 1.1.1

With the root `compose.yml`, 1.1.1 opens Scalengi to the network, in plain HTTP; earlier releases answered only on the machine itself. To keep it there, write `SCALENGI_LISTEN=127.0.0.1` in the `.env` file next to `compose.yml` before `docker compose up -d`. To turn HTTPS on, set `SCALENGI_DOMAIN` ([README](../../README.md#https-in-one-line)). `deploy/compose.production.yml` does not change.

## Skipping versions

You can go straight from any release to a later one, for example from 1.0.0 to 1.10.0. Migrations are numbered and the migration services apply every one you are missing, in order, exactly as if you had installed each release in turn: there is a single path for the schema. Before applying anything, they check the fingerprint of every migration already applied. Each Core migration runs in its own transaction, and the identity migrations run in one: a failed migration leaves the database at the last one that succeeded, and the service does not start. Restore the backup, or fix the cause and start again.

Rolling back after a migration means restoring the backup. An older image refuses to start on a schema it does not know, instead of running against it.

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
