# Migrations, proxy and logs

## Migrations

Files in `db/migrations` are immutable once released. 1.0.0 starts from a single baseline, `001-baseline.sql`. To add a migration, add a file and its SHA-256 entry in `db/manifest.json`, then the Compose mount and the `deploy/init-migration-checksums.sql` registry. `make check` refuses drift and omissions. New bootstraps record the checksums; readiness checks the expected versions and the runtime role, without running DDL.

The operator uses `MIGRATION_DATABASE_URL` with the migrator role and `scalengi-core-api migrate`. The command serializes migrations with a PostgreSQL lock, checks the whole history before any change and records each new checksum in the schema transaction. The production Compose file runs it as the one-shot `core-migrate` service; identity has the same command, `scalengi-identity-api migrate`, run by `identity-migrate`.

An installation without recorded checksums must be backed up, its history and schema checked against the canonical files, and then adopted explicitly with `migrate --adopt-existing`. This option records the operator's check; on its own it does not prove that the older schema is identical. A checksum already recorded and different stays refused. Test on a copy before production. Never use the application role for a migration.

## Branding of the served page

The HTML served before sign-in (title, icon, link previews) takes the branding of the organization designated by `SCALENGI_BRANDING_ORGANIZATION` (a UUID), or of the instance's only organization if there is just one; otherwise Scalengi's.

## Proxy

By default the Core ignores `X-Forwarded-For`. Set `TRUSTED_PROXY_IPS` to the exact IP addresses of the only proxies that reach the Core socket (32 at most, no CIDR). They must **overwrite** the header with a single client address; chains and duplicates are refused. Restrict network access to the Core. The Core logs a warning at startup in production when the list is empty.

Rate-limiting counters stay specific to each Core instance. The production front end must carry the global quotas and volumetric protection. Do not declare every client as a trusted proxy.

## Logs

Core and identity write JSON to stdout. A request is correlated by an identifier, method, route pattern, status and duration; URL parameters, bodies, e-mails, cookies and secrets are not recorded. Creations, changes and deletions of accounts and registration settings carry actor and resource identifiers. Identity records access to sensitive routes and server errors; user identifiers remain data with restricted access and retention.

The **security log** (Administration → Security log) keeps the sign-ins, refusals, locks and changes of accounts and sign-in settings of the whole instance in the identity database ([ADR 0046](../adr/0046-security-journal.md)). Only instance administrators read it, export it to CSV or change its retention (365 days by default). It holds names, e-mail addresses and client addresses: set the retention your policy requires. Behind a proxy, the client address is right only if `TRUSTED_PROXY_IPS` is set. It is separate from the audit log of each organization, and is part of the backup of the identity database.

**Open sessions** ([ADR 0048](../adr/0048-open-sessions.md)): each person sees in Mon compte the browsers where their account is signed in, and can close them; an instance administrator can close every session of an account from Administration → Users. The browser and the client address of each session are kept in the identity database for as long as the session lasts.

The host must collect and protect these logs, set their retention, configure alerts and provide infrastructure metrics. No external collection service is configured. Test reports include only synthetic accounts; cookies are redacted before archiving.

## Extension migrations

Each extension carries its migrations and checksums in its manifest. A binary that includes extensions applies the Core, then the extensions, with `migrate`; `--core-only` stops after the Core. The `extension_migrations` registry (extension, version, checksum) replaces `schema_migrations` for those files.
