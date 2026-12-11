# Scalengi

Scalengi is a collaborative platform to model how an organization works and keep that model alive: processes, architecture, responsibilities and the objects behind them, in one place.

![A BPMN process in the Scalengi editor](docs/screenshots/public/editor.png)

## What it does

- **Diagrams in several notations.** BPMN, ArchiMate, C4, flowcharts, organization charts, capability maps and SIPOC, in one editor with real-time collaboration.
- **Catalogs.** Processes grouped by catalog, with access rights, categories and the notations each catalog allows.
- **Versions and publication.** Drafts, reviews, published versions, restore, and read-only public links to a published version.
- **Responsibilities.** RACI assignments on elements, inherited from BPMN pools and lanes.
- **Inventories.** The objects behind the diagrams (applications, sites, equipment…), described by a metamodel you can edit, and linked to diagram elements.
- **Feedback.** Comments on a diagram or on one element, with replies, votes and an analysis of what teams say.
- **Open data.** A read-only OData feed for Power BI or Excel with per-member tokens, and a REST API described in OpenAPI.
- **Audit and single sign-on.** An audit log for administrators, and sign-in with Microsoft Entra ID or any OpenID Connect provider.
- **Presentation mode.** Walk through a process and dive into linked diagrams.
- **Organizations, roles and languages.** Several organizations per installation, access roles with levels, and an interface in English, French and Spanish.

![Inventory list with its detail panel](docs/screenshots/public/inventory.png)

## Try it in your browser

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/Scalengi/scalengi?quickstart=1)

The button starts Scalengi in a GitHub Codespace, with an English demo organization already loaded: a fictitious industrial group whose landscape uses real products such as SAP S/4HANA, Siemens Opcenter, Salesforce and Azure. Only your GitHub account can open it. Codespaces is billed to your GitHub account beyond its free monthly quota.

The first start takes a few minutes (usually 3 to 5). Then Scalengi opens in a new tab, and the Codespace shows how to sign in:

> **Sign in to the Codespace**
>
> - **Address:** the new tab, or port **8080** in the **Ports** tab
> - **E-mail:** `admin@scalengi.localhost`
> - **Password:** `Scalengi-Demo-1`
>
> The port is private to your GitHub account: do not make it public without changing this password first. `python3 .devcontainer/demo.py` prints these details again in the Codespace terminal.

## Install

You need Docker with Compose v2.24 or later. The images run natively on Intel and AMD processors and on ARM ones, Apple Silicon Macs included. In an empty folder:

```bash
curl -fsSLO https://github.com/Scalengi/scalengi/releases/latest/download/compose.yml
docker compose pull && docker compose up -d
```

That is the whole installation. The first start generates every database password and key in a Docker volume, so there is no file to fill in, and creates an administrator with a one-time password.

> **First sign-in**
>
> 1. **Address:** http://localhost:8080
> 2. **E-mail:** `admin@scalengi.localhost`
> 3. **Password:** a one-time password; print it, from the folder of `compose.yml`, with
>
>    ```bash
>    docker compose logs identity | grep -A2 "administrator created"
>    ```
>
>    ```text
>    Scalengi administrator created.
>      Email     admin@scalengi.localhost
>      Password  <generated password>
>    ```
>
> Scalengi then asks you to choose your own password: the one-time password works for the first sign-in only.

Docker Desktop then lists six containers, three of them stopped. That is expected: `secrets`, `core-migrate` and `identity-migrate` run once at each start (they create the secrets, then apply the two database schemas) and exit when they succeed. `docker compose ps` shows only the three that keep running: `database`, `identity` and `core`. If one of the three one-shot containers exited with an error, `docker compose logs <name>` says why.

Then create an organization, and pick **With demo data** to explore a fictitious industrial group.

To use another e-mail or port, set `SCALENGI_ADMIN_EMAIL` or `SCALENGI_PORT` in the environment, or in a `.env` file next to `compose.yml`, before the first start.

Scalengi follows the browser's language when it is English, French or Spanish, and English otherwise. A new organization starts in the language of the person who creates it. Set `SCALENGI_DEFAULT_LANGUAGE=fr` (or `es`) to fall back to another language; each organization then picks its languages in its settings, and each person their own. An upgrade never changes the language of existing organizations.

```bash
docker compose stop        # stop, keep the data
docker compose up -d       # start again, or apply a change
docker compose down -v     # delete the containers, data and secrets
```

If you lose access, create another administrator; it prints its own one-time password:

```bash
docker compose exec identity scalengi-identity-api create-admin --email you@example.org
```

### Back up and upgrade

Back up both databases and the connector key, from the folder of `compose.yml`:

```bash
docker compose exec -T database pg_dump -U postgres -d scalengi --format=custom > scalengi.dump
docker compose exec -T database pg_dump -U postgres -d scalengi_identity --format=custom > scalengi-identity.dump
docker compose run --rm --no-deps -T --entrypoint cat secrets /run/scalengi/core/connector-key > connector-key
```

Administrators see a notification when a new release is out. To upgrade, back up, read the release notes, then download the new `compose.yml` over the old one and start again:

```bash
curl -fsSLO https://github.com/Scalengi/scalengi/releases/latest/download/compose.yml
docker compose pull && docker compose up -d
```

The migrations run before the services restart, and you can skip versions. Restoring a backup and rolling back are described in [Upgrade](docs/operations/upgrade.md) and [Back up and restore](docs/operations/production.md#back-up-and-restore).

From a clone of this repository, `docker compose up -d --build` builds the images from these sources instead of pulling them.

This setup serves plain HTTP on 127.0.0.1, with one API instance. For a server other people use, follow [Production](docs/operations/production.md).

> **Scalengi is an internal tool.** Do not expose it directly on the Internet: run it on a private network, behind a TLS reverse proxy and a VPN or zero-trust access proxy, with single sign-on. See [Exposure](docs/operations/production.md#exposure).

## Architecture

| Part | Technology | Path |
| --- | --- | --- |
| Web application | React, TypeScript, Vite | `apps/web` |
| Core API | Rust (axum, SQLx), PostgreSQL with row-level security | `services/core-api` |
| Identity | Rust, PostgreSQL, OIDC | `services/identity-api` |
| Diagram editor | Scalengi Modeling package, consumed by version | `vendor/` |
| Database migrations | SQL, versioned and checksummed | `db/migrations` |

Decisions are recorded as ADRs in [`docs/adr`](docs/adr).

## Develop

Requirements: Node 24.21, pnpm 10.32, Rust 1.99 (pinned in `rust-toolchain.toml`), Docker.

```bash
pnpm install --frozen-lockfile
pnpm -r build
pnpm lint
pnpm typecheck
pnpm test
make check
```

PostgreSQL integration tests and browser recipes are described in [Running the workspace](docs/foundations/running-workspace.md). Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Community

Questions, bug reports, ideas and feedback all go to [GitHub Discussions](https://github.com/Scalengi/scalengi/discussions): Q&A for help and bugs, Ideas for features. The repository has no public issue tracker.

## License

Scalengi is **source-available** under the [Business Source License 1.1](LICENSE). Each version converts to the GNU Affero General Public License v3 four years after its first public release. The Additional Use Grant in the license says which production uses are allowed before that date.

Extensions such as Telemetry are distributed separately under a commercial license.

## Security

Please do not post a vulnerability in a public discussion. See [SECURITY.md](SECURITY.md).
