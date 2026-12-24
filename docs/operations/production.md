# Run Scalengi in production

`deploy/compose.production.yml` runs the published images behind your HTTPS reverse proxy: one PostgreSQL server with two databases (business data, and accounts), the identity service and the Core. Unlike `compose.yml` at the root of the repository, it runs in production mode, with `Secure` cookies, an exact HTTPS origin, the `standard` installation profile and no demonstration account.

## Exposure

Scalengi is an internal tool: it holds how your organization works, who is responsible for what and the objects behind it. **Do not expose it directly on the Internet.** The recommended setup:

- **Private network access only.** Reach it from the corporate network, a VPN, or a zero-trust access proxy (identity-aware proxy) that authenticates users before any request reaches Scalengi.
- **TLS termination at a reverse proxy** you operate, the only component that listens on the network. The Compose file publishes the Core on `127.0.0.1` only; never change it to `0.0.0.0` or publish the databases or the identity service.
- **Single sign-on with MFA** through your identity provider, with local passwords kept for a break-glass administrator.
- **Declared proxies** in `SCALENGI_TRUSTED_PROXY_IPS`, so rate limits and account locking see real client addresses.
- **Restricted outbound traffic**: the Core needs only your identity provider, OData sources you configure and, if you enable it, the release check.

If you must offer access from outside, put it behind that access proxy or VPN rather than opening the application itself. Public read-only links to a published diagram are the one feature designed for outside readers; they show only what a manager chose to share.

## Images

| Image | Content |
| --- | --- |
| `ghcr.io/scalengi/scalengi/core-api:<version>` | API and web interface |
| `ghcr.io/scalengi/scalengi/identity-api:<version>` | Accounts, sessions and single sign-on |

Both run on a distroless base (no shell, no package manager) as user `10001`, with a built-in health check (`--healthcheck`). Tags follow SemVer (`1.0.0`, `1.0`, `1`); there is no `latest` tag. Pin a version, or a digest, in `SCALENGI_VERSION`.

## Prepare

1. Copy `deploy/production.env.example` to a private file outside the repository (mode `0600`) and fill it in. Generate each secret, for example with `openssl rand -hex 24`.
2. `SCALENGI_PUBLIC_ORIGIN` is the exact origin users open: scheme and host, no path, no trailing slash (`https://scalengi.example.org`).
3. Start:

   ```bash
   docker compose --env-file /private/path/scalengi.env -f deploy/compose.production.yml up -d --wait
   ```

   To build the images from these sources instead of pulling them, add `-f deploy/compose.build.yml` and `--build`.

On every start, two one-shot services apply the schemas with the migrator roles and exit: `core-migrate` (`scalengi-core-api migrate`) and `identity-migrate` (`scalengi-identity-api migrate`). The identity service and the Core start only once they have succeeded. Both then show as exited in `docker compose ps -a` and in Docker Desktop: that is their normal state, not a failure.

Only `127.0.0.1:${SCALENGI_PORT}` is published. The database and the identity service are never published. Each database has a migrator role that owns it and a restricted runtime role, and no role can connect to the other database: the Core never reaches the accounts.

## HTTPS included in compose.yml

The root `compose.yml` can serve HTTPS by itself: set `SCALENGI_DOMAIN` (a host name, without `https://`) in the `.env` file next to it and run `docker compose up -d`. It starts a Caddy proxy on ports 80 and 443, switches the Core to production mode with `Secure` cookies and an exact origin, and keeps the plain HTTP port on `127.0.0.1`. Remove the line and run the same command to go back.

- **Public name:** the certificate comes from Let's Encrypt and renews itself. Ports 80 and 443 must be reachable from the Internet for the validation; the [Exposure](#exposure) advice still applies to everything else.
- **Internal name or IP address:** add `SCALENGI_TLS=internal`. Caddy signs the certificate with its own authority. Export it and install it on the computers that open Scalengi, so that browsers stop warning:

  ```bash
  docker compose cp https:/data/caddy/pki/authorities/local/root.crt scalengi-root.crt
  ```

Certificates live in the `https-data` volume. Use `deploy/compose.production.yml`, below, when you already run a reverse proxy or want to manage the secrets yourself.

## HTTPS reverse proxy

Point the proxy (on the same host) at `127.0.0.1:${SCALENGI_PORT}`, terminate TLS and forward the original `Host` header. For example with Caddy:

```
scalengi.example.org {
    reverse_proxy 127.0.0.1:8080 {
        header_up X-Forwarded-For {remote_host}
    }
}
```

Set `SCALENGI_TRUSTED_PROXY_IPS` to the address the proxy connects from, as the container sees it. It is the only peer whose `X-Forwarded-For` is believed, and the per-address budgets (sign-in, locking) depend on it. **Without it, every client shares the proxy's address** and a few failed sign-ins can slow down everyone. The Core logs a warning at startup when the setting is empty.

The Core closes a connection whose request head does not arrive within 15 seconds (also between two requests on a kept-alive connection), buffers at most 64 KiB of head and serves at most 2,048 connections at once. Keep the proxy's own client timeouts in place: it is the component that faces the network.

## First administrator

A production installation starts with no account and no demonstration account. Create the first administrator from the identity container, once the stack runs:

```bash
docker compose --env-file /private/path/scalengi.env -f deploy/compose.production.yml \
  exec identity scalengi-identity-api create-admin --email admin@example.org
```

The command prints a generated password once. Sign in through the HTTPS origin with that e-mail and password: Scalengi asks for a new password at once. Then create the first organization.

Running the command needs access to the Docker host, which already controls the whole installation; nothing is exposed on the network. The same command creates another administrator later, for example to recover access. Further accounts are created from **Administration → Users** (with a password the person must change at first sign-in) or through single sign-on.

## Upgrade

1. Read the release notes, in particular the **Operator action** lines.
2. The upgrade [copies both databases first](upgrade.md#the-backup-before-each-upgrade). Keep your own backup on another machine (see below).
3. Set `SCALENGI_VERSION` to the new version and run `up -d --wait` again. The migration services apply every migration between your version and the new one, in order, before the services restart. You can jump several versions at once.

Going back after a migration means restoring the backup: an older image refuses to start on a newer schema. See [Upgrade](upgrade.md).

## Back up and restore

`backup now` and `backup restore` do this on one machine ([Upgrade](upgrade.md#the-backup-before-each-upgrade)). The steps below are for your own backups, or for another server.

One PostgreSQL server holds both databases: `scalengi` (business data) and `scalengi_identity` (accounts, sessions, single sign-on). Back up both, in the same pass, together with the two encryption keys.

```bash
docker compose -p scalengi exec -T database pg_dump -U postgres -d scalengi --format=custom > scalengi.dump
docker compose -p scalengi exec -T database pg_dump -U postgres -d scalengi_identity --format=custom > scalengi-identity.dump
```

Keep `SCALENGI_CONNECTOR_KEY` with them (with the root `compose.yml`, it is the file `core/connector-key` of the `secrets` volume), and `SCALENGI_AUTH_ENCRYPTION_KEY` (the file `identity/encryption-key`). Store everything encrypted, off the host.

To restore, on the same installation or on a new one started with the same version:

1. Stop the services that write: `docker compose -p scalengi stop core identity`.
2. Empty both databases. Loading a dump does not remove what a newer version added, and those leftovers would block the next upgrade. This deletes their current content: check first that both dumps are readable (`docker compose -p scalengi exec -T database pg_restore --list < scalengi.dump`, then the same for `scalengi-identity.dump`).

   ```bash
   docker compose -p scalengi exec -T database psql -U postgres -d scalengi -c "DROP OWNED BY scalengi_migrator;"
   docker compose -p scalengi exec -T database psql -U postgres -d scalengi_identity -c "DROP OWNED BY identity_migrator;"
   ```

3. Load each dump with the role that owns its database:

   ```bash
   docker compose -p scalengi exec -T database pg_restore -U postgres -d scalengi --role=scalengi_migrator --clean --if-exists --no-owner --exit-on-error --single-transaction < scalengi.dump
   docker compose -p scalengi exec -T database pg_restore -U postgres -d scalengi_identity --role=identity_migrator --clean --if-exists --no-owner --exit-on-error --single-transaction < scalengi-identity.dump
   ```

4. Before reopening, close what the backup must not bring back: open editing sessions, sign-in sessions, public links and OData tokens (a backup can predate a revocation; people recreate the links and tokens they need).

   ```bash
   docker compose -p scalengi exec -T database psql -U postgres -d scalengi -c "DELETE FROM modeling_sessions; UPDATE process_public_shares SET revoked_at = COALESCE(revoked_at, clock_timestamp()); UPDATE odata_feed_tokens SET revoked_at = COALESCE(revoked_at, clock_timestamp());"
   docker compose -p scalengi exec -T database psql -U postgres -d scalengi_identity -c "DELETE FROM tower_sessions;"
   ```

5. Put back both keys if the installation is new, then `docker compose -p scalengi up -d --wait`. The migration services check the restored schemas; everyone signs in again.

A backup that was never restored is not a verified backup: try this procedure on a test installation.

## Sessions and accounts

`SCALENGI_AUTH_SESSION_HOURS` sets the inactivity expiry (1 to 168 hours); `SCALENGI_AUTH_SESSION_MAX_DAYS` the absolute age of a session, even an active one (1 to 90 days, 7 by default). After 50 consecutive failed passwords, an account is locked for 15 minutes and `account.locked` is logged.

## Second factor

People who sign in with a password can turn on a second factor in **My account**: a code of six digits from an authenticator application, and ten single-use recovery codes. In **Administration › Authentication**, an instance administrator can require it of the instance administrators or of every account with a password. The setting is off by default and applies at once, even to people already signed in. Single sign-on keeps the second factor of its provider.

`SCALENGI_AUTH_ENCRYPTION_KEY` (or `SCALENGI_AUTH_ENCRYPTION_KEY_FILE`) encrypts the secrets of the authenticator applications: 64 hexadecimal characters, `openssl rand -hex 32`. The root `compose.yml` generates it, also when an earlier installation is upgraded. Without it, nobody can turn a second factor on. Keep it with the backups and never change it: with another key the codes of the applications no longer work. The recovery codes still do, and an administrator can reset an account.

- **Someone lost their device and their recovery codes**: an instance administrator opens the member in **Administration › Users** and resets the second factor, after checking who is asking. The sessions of the account are closed.
- **The only administrator lost theirs**: on the server, create another administrator with `scalengi-identity-api create-admin --email …`, sign in with it and reset the first account.
- **Wrong codes**: every fifth one in a row blocks the codes of the account, for 15 minutes the first time, then twice as long each time, up to a day. Recovery codes still work. Everything is recorded in the security log.
- **Codes refused although they are right**: check the clock of the server. A code is accepted 30 seconds early or late.

## Connector key

`SCALENGI_CONNECTOR_KEY` (or `SCALENGI_CONNECTOR_KEY_FILE`) encrypts the connector secrets stored in the database: 64 hexadecimal characters, for example `openssl rand -hex 32`. It is required. Keep it with the backups: without it, a restored database keeps its data but its stored connector secrets cannot be read and must be entered again.

## Storage quota

`SCALENGI_STORAGE_QUOTA_MB` caps the database space each organization may use (diagrams, versions, history, inventories): 5120 MB when empty, `0` for no limit. At the ceiling, writes that would grow the database are refused with `409 CAPACITY_REACHED` and the Core logs `storage.quota_reached`; reading and deleting keep working. A value that is not a number stops the Core at startup. Watch the free disk space of the database volume as well.

`SCALENGI_DEFAULT_LANGUAGE` (`en`, `fr`, `es` or `de`, `en` when empty) is the language of the sign-in screens when the browser asks for none of these, and of an organization created through the API without a `locale`. Any other value stops the Core at startup. Existing organizations keep their own languages; an administrator adds a newly shipped one in **Tool settings → General**.

## Verify the images

Each release image is signed with cosign (keyless) by the release workflow and comes with an SPDX SBOM:

```bash
cosign verify \
  --certificate-identity 'https://github.com/Scalengi/scalengi/.github/workflows/release.yml@refs/heads/main' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  ghcr.io/scalengi/scalengi/core-api@sha256:<digest>
```

## Further

- Single sign-on: `docs/operations/sso-entra.md`.
