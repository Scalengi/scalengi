<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/images/hero-dark-still.svg">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/hero-light-still.svg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.svg">
    <img src="docs/images/hero-light.svg" width="100%" alt="Scalengi: model how your organization works, keep it alive. People, tools and knowledge connect and become a process, the process shows where work waits and what comes next, then everything gathers back into the logo.">
  </picture>
</p>

<h1 align="center">Scalengi</h1>

<p align="center">
  <strong>Model how your organization works, and keep that model alive.</strong><br>
  Processes, responsibilities, versions and field feedback in one place, on your own server.
</p>

<p align="center">
  <a href="https://scalengi.com">Website</a> ·
  <a href="https://scalengi.com/docs/">Documentation</a> ·
  <a href="https://github.com/Scalengi/scalengi/discussions">Forum</a> ·
  <a href="https://github.com/Scalengi/scalengi/releases">Releases</a>
</p>

<p align="center">
  <a href="https://codespaces.new/Scalengi/scalengi?quickstart=1"><img src="https://github.com/codespaces/badge.svg" alt="Open in GitHub Codespaces"></a>
</p>

A process drawn once and filed away is soon wrong. Scalengi keeps it in use: process and quality managers draw it together and publish it after approval, and the people who do the work read it, comment on it and say what no longer matches.

## What you can do

- **Draw together.** Several people edit the same diagram live. BPMN, flowcharts, SIPOC, organization charts, capability maps, ArchiMate, C4, GRAFCET and UML classes share one editor, with automatic layout for BPMN.
- **Say who does what.** Give each step its RACI roles, or let it inherit them from its pool and lane, and read the whole process as a matrix.
- **Publish with confidence.** Viewers see the published version while the next one is a draft. Compare the two, send the draft through an approval workflow, restore an earlier version, or share a read-only public link.
- **Listen to the field.** Anyone who can read a diagram can comment on it, or on one of its steps. Others reply and vote, and an analysis shows what comes up most.
- **Keep it organized.** Catalogs group diagrams by category and level, each with its own access rights and notations.
- **Link what the work relies on.** Inventories describe your applications, sites or equipment, with the attributes and relations you choose, and connect them to the steps that use them.
- **Present it.** Walk through a process step by step and dive into the diagrams it links to.

<table>
  <tr>
    <td width="50%" valign="top"><a href="docs/screenshots/public/feedback.png"><img src="docs/screenshots/public/feedback.png" alt="A published order process with a comment open on the step Check stock"></a><br><sub><strong>Field feedback.</strong> A comment sits on the step it is about.</sub></td>
    <td width="50%" valign="top"><a href="docs/screenshots/public/raci.png"><img src="docs/screenshots/public/raci.png" alt="The RACI matrix of a machine breakdown process, under its diagram"></a><br><sub><strong>Responsibilities.</strong> The RACI matrix, under the diagram.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="docs/screenshots/public/approval.png"><img src="docs/screenshots/public/approval.png" alt="A published process whose next version waits for the Quality approval step"></a><br><sub><strong>Approval.</strong> The next version waits for Quality; viewers keep the published one.</sub></td>
    <td width="50%" valign="top"><a href="docs/screenshots/public/catalog.png"><img src="docs/screenshots/public/catalog.png" alt="A catalog of business processes listed by category and level"></a><br><sub><strong>Catalog.</strong> Processes by category and level, with their status.</sub></td>
  </tr>
</table>

It also fits into what you already run: single sign-on with Microsoft Entra ID or any OpenID Connect provider, a second factor for password accounts, access roles, an audit log, a [REST API](docs/contracts/api-overview.md), a read-only OData feed for Excel or Power BI, and an interface in English, French, Spanish and German.

Process intelligence is coming next.

## Try it in your browser

[Open Scalengi in GitHub Codespaces](https://codespaces.new/Scalengi/scalengi?quickstart=1). It starts with a demo organization, a fictitious manufacturer, usually in 3 to 5 minutes. Then it opens in a new tab:

- **E-mail:** `admin@scalengi.localhost`
- **Password:** `Scalengi-Demo-1`

Only your GitHub account can open it: do not make port 8080 public without changing this password first. Codespaces is billed to your GitHub account beyond its free monthly quota.

## Install

You need Docker with Compose v2.24 or later, on an Intel, AMD or ARM machine, Apple Silicon included. In an empty folder:

```bash
curl -fsSLO https://github.com/Scalengi/scalengi/releases/latest/download/compose.yml
docker compose pull && docker compose up -d
```

That is all: there is no file to fill in. The first start generates the secrets and creates an administrator. Print its one-time password:

```bash
docker compose logs identity | grep -A2 "administrator created"
```

Open http://localhost:8080, sign in as `admin@scalengi.localhost` and choose your own password. Then create an organization, **With demo data** if you want something to explore.

> [!IMPORTANT]
> Scalengi is an internal tool. This first installation answers in plain HTTP to your whole network, which suits a trial on a network you trust. For real use, [turn HTTPS on](#https-in-one-line), and never expose Scalengi directly on the Internet: see [Exposure](docs/operations/production.md#exposure).

### Everyday commands

Run them from the folder of `compose.yml`.

```bash
docker compose stop        # stop, keep the data
docker compose up -d       # start again, or apply a change
docker compose down -v     # DELETE every diagram, account and secret, for good
```

<details>
<summary><strong>Some containers are stopped. Is that normal?</strong></summary>

Yes. `secrets`, `backup`, `core-migrate` and `identity-migrate` run once at each start, then exit. Three keep running: `database`, `identity` and `core`. If one of the four exited with an error, `docker compose logs <name>` says why.

</details>

<details>
<summary><strong>I lost access</strong></summary>

Create another administrator. The command prints its one-time password:

```bash
docker compose exec identity scalengi-identity-api create-admin --email you@example.org
```

</details>

### Settings

None is required. Write them in a `.env` file next to `compose.yml`, then run `docker compose up -d`.

| Setting | What it does |
| --- | --- |
| `SCALENGI_PORT=9000` | Uses another port than 8080 |
| `SCALENGI_LISTEN=127.0.0.1` | Keeps Scalengi on the machine it runs on |
| `SCALENGI_URL=http://192.168.1.50:8080` | Sets the one fixed address that single sign-on needs |
| `SCALENGI_ADMIN_EMAIL=you@example.org` | Names the first administrator; set it before the first start |
| `SCALENGI_DEFAULT_LANGUAGE=fr` | Language used when the browser asks for none of `en`, `fr`, `es` and `de` |

From another computer of the network, open `http://<server address>:8080`. Docker opens this port even when a firewall such as `ufw` runs on the machine, so never install Scalengi this way on a machine reachable from the Internet.

### HTTPS in one line

Point a domain name at the server, then, in the folder of `compose.yml`:

```bash
echo "SCALENGI_DOMAIN=scalengi.example.org" >> .env
docker compose up -d
```

Open `https://scalengi.example.org`. The included [Caddy](https://caddyserver.com) proxy gets its certificate from Let's Encrypt, which needs a public name and ports 80 and 443 free and reachable from the Internet.

Without a public name, use the internal name or the IP address of the server, and add `SCALENGI_TLS=internal`:

```bash
echo "SCALENGI_DOMAIN=192.168.1.50" >> .env
echo "SCALENGI_TLS=internal" >> .env
docker compose up -d
```

Browsers then warn until you [trust the certificate authority of the proxy](docs/operations/production.md#https-included-in-composeyml). If you already run a reverse proxy, follow [Production](docs/operations/production.md) instead.

### Kubernetes

Each release comes with a Helm chart, PostgreSQL included. See [Kubernetes](docs/operations/kubernetes.md).

```bash
helm install scalengi https://github.com/Scalengi/scalengi/releases/latest/download/scalengi-chart.tgz \
  --namespace scalengi --create-namespace --set url=https://scalengi.example.org
```

### Back up and upgrade

Copy both databases and the two encryption keys, then keep the four files on another machine:

```bash
docker compose exec -T database pg_dump -U postgres -d scalengi --format=custom > scalengi.dump
docker compose exec -T database pg_dump -U postgres -d scalengi_identity --format=custom > scalengi-identity.dump
docker compose run --rm --no-deps -T --entrypoint cat secrets /run/scalengi/core/connector-key > connector-key
docker compose run --rm --no-deps -T --entrypoint cat secrets /run/scalengi/identity/encryption-key > encryption-key
```

Administrators see a notification when a release is out. Back up, read the [release notes](https://github.com/Scalengi/scalengi/releases), then run the two installation commands again:

```bash
curl -fsSLO https://github.com/Scalengi/scalengi/releases/latest/download/compose.yml
docker compose pull && docker compose up -d
```

You can skip versions. Scalengi also makes [its own copy before each upgrade](docs/operations/upgrade.md#the-backup-before-each-upgrade), on the same machine. To go back, see [Back up and restore](docs/operations/production.md#back-up-and-restore).

## Community

Questions, bug reports and ideas all go to the [forum](https://github.com/Scalengi/scalengi/discussions): **Q&A** for help and bugs, **Ideas** for features. There is no public issue tracker.

Pull requests are opened by the maintainers for now, so propose a change on the forum before you write code. [CONTRIBUTING.md](CONTRIBUTING.md) explains how it works, with the [Contributor License Agreement](CLA.md) every contributor signs.

Report a vulnerability privately, never on the forum: see [SECURITY.md](SECURITY.md).

## Develop

The web application is in React and TypeScript, the services in Rust, and the data in PostgreSQL. The diagram editor is a package of its own, [Scalengi Modeling](https://github.com/Scalengi/scalengi-modeling).

You need Node 24.21, pnpm 10.32, Rust 1.100 and Docker.

```bash
pnpm install --frozen-lockfile
pnpm -r build
pnpm lint
pnpm typecheck
pnpm test
make check
```

`docker compose up -d --build` runs the application from your clone. [Start here](START_HERE.md) leads to the architecture, the code standards and the integration tests, and [`docs/adr`](docs/adr) records the decisions.

## License

Scalengi is **source-available** under the [Business Source License 1.1](LICENSE). You can use it in production for your own organization, and to produce diagrams and reports for your clients. Consultants can install, configure and support it. You cannot offer it to others as a commercial product or service that competes with Scalengi. The [license](LICENSE) gives the exact terms.

Each version becomes free software, under the GNU Affero General Public License v3, four years after its first public release.
