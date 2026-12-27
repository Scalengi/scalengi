# Changelog

All notable changes to Scalengi are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## Next version — Unreleased

### Fixed

- Viewing as a role or a function that is deleted at the same moment says that the view is no longer available, instead of a general error. API: a request cancelled by a concurrent change answers `503 BUSY` instead of `500`.

## 1.4.0 — 2026-12-26

### Added

- **The interface in German.** Sign-in, screens, messages, lists, the enterprise metamodel and the demo organization exist in German. A new organization offers it; in an existing one, an administrator adds it in **Tool settings → General**. `SCALENGI_DEFAULT_LANGUAGE` accepts `de`. The tools of the diagram editor are in German too, with [Scalengi Modeling 1.3.0](https://github.com/Scalengi/scalengi-modeling/releases/tag/v1.3.0).
- **Linked objects only.** An inventory has a third access choice, next to "by access role" and "restricted to some people": only administrators open its list, and everyone else sees an object where a diagram links to it. Metamodel → the type → Access.
- **Part of an inventory in a catalog.** A catalog that allows only some inventories can keep, for each one, only the objects of a list view shared with the organization. Diagrams of the catalog then offer and show these objects only. Catalog settings → Inventories.
- **Objects in a catalog.** The same setting can open an inventory to the members of the catalog: they get an Objects list next to the diagrams, read only, without access to the Inventories area.
- **Relations read in both directions.** In the metamodel, a relation has its own tab, a text in each direction ("uses", "is used by") and its rules. Objects can be linked from either end (ADR 0055).
- **View as a role or a function.** An administrator browses the application with the rights of an access role, a function, or both, read only, from the account menu. The server applies the usual checks, and the start, the changes and the end are in the audit log (ADR 0054).
- **Content in several languages.** An organization can translate the names and descriptions of its diagrams and the texts of its inventory objects. Everyone reads them in the language of their interface, a search finds them in any language, and a text not translated yet shows the reference with a mark. Off by default: Tool settings → General → Content languages (ADR 0057).
- **Second factor.** An account with a password can ask for a code from an authenticator application, with ten recovery codes. An instance administrator can require it, for the administrators or for everyone, and reset it for someone who lost their phone (ADR 0063).
- **Kubernetes.** A Helm chart installs Scalengi on a cluster with one command, database included or external. It is tested on k3s. Each release attaches it (ADR 0059).
- **Proof that the logs were not altered.** The security log and the audit logs are sealed in a chain of fingerprints. `scalengi-core-api verify-audit` and `scalengi-identity-api verify-journal` name the first event that was changed or removed (ADR 0053).

### Changed

- **One word per notion.** A glossary (`docs/foundations/glossary.md`) sets the terms of the interface in French, English, Spanish and German, and the texts follow it. In English, the approval screens now say _approver_, _workflow_ and _approve_ everywhere, people who read what is published are _viewers_, and the A of RACI is _Accountable_. In Spanish, a diagram is always _diagrama_ and an OData feed _flujo_.
- Searching inventory objects to link to a diagram now requires the right to edit that diagram. A list view used by a catalog can no longer be deleted or made private.
- API: changing a relation through its type answers `409 INVENTORY_RELATION_ROUTE`; use `/inventory/relations`. Reading is unchanged. In lists, the columns of relations come after the attributes.
- **Typed document writes.** Links, responsibilities, approval settings, public links, drafts and version restores read typed inputs in the Core. Nothing changes for API clients.

### Fixed

- **Leaving a diagram right after a change no longer loses it.** Going to another page, changing organization or signing out while the editor was still saving dropped the last changes, without a word. Scalengi now finishes saving first, including a text still being typed on the canvas, and asks before leaving if the server does not answer. If the session ends meanwhile, the sign-in page says that changes are waiting in this tab.
- **Approving publishes what was read.** When someone changed a diagram while an approver was examining it, the approval applied to the new proposal, although the screen still showed the former one. Scalengi now says that the proposal changed and waits until the new one has been read again, for an approval as for a refusal. The reason being written stays.
- **The CSV export of an inventory list contains the choices.** The columns of a choice attribute, such as a criticality or a lifecycle phase, came out empty although the list showed their value.
- In inventory lists, the labels of choices and relations no longer fill the whole height of the row.
- When an inventory object cannot be saved, the reason shows next to the **Save** button. It was at the end of the record, out of sight.
- Changing organization from a diagram opened by a link opens the chosen organization, not the previous one again.
- The tools of the diagram editor (library, properties, menus) follow the language of the interface. They stayed in French in an English or Spanish interface.
- **Tool settings → Modules** names the inventories module in French and Spanish. It stayed in English.
- **A truncated OData answer no longer removes objects.** A synchronization that would delete many objects at once (three or more, and over a fifth of the inventory) now stops and keeps the inventory with its diagram links, which did not come back with the next complete answer. The connection screen shows the refusal, and lets you confirm a real removal.
- **Changing the type of an attribute no longer alters its values.** From text, `12,000` became 12, `00042` became 42 and `03/04/2026` became 3 April without a word. A value that can be read in two ways, or that would lose digits, now stops the change: the screen names the objects to fix and the accepted formats, and nothing is saved.
- Deleting inventory objects now says that their links with diagram elements are deleted too.
- The message that refuses a diagram placed too deep now gives the real limit, five levels.
- The editor takes its phone layout, without the minimap, even when the window shrinks while the diagram is loading.
- Relations and inventory exports answer much faster in an organization with tens of thousands of links.
- Restoring a backup now also revokes the OData tokens, like the public links: create them again.
- Import and live editing messages that stayed in French now follow the language of the interface.
- The minimap shows the shapes inside a pool, a lane or a group. It drew these as solid black blocks.

### Upgrade

- **A backup before every upgrade.** `docker compose up -d` with a new version first copies both databases and the encryption keys, and keeps the last five copies. If the copy fails, nothing is upgraded. `docker compose run --rm backup restore <name>` puts one back. The first start creates the `backups` volume, on the same disk: set `SCALENGI_BACKUP_DIR` to use another folder, and keep copies on another machine. On Kubernetes, back up yourself as before.
- **All or nothing.** The Core migrations of an upgrade now share one transaction, and the identity ones follow. If a Core migration stops, nothing is changed and the previous version starts again.
- Scalengi refuses to start on an empty database when the installation is more than an hour old, instead of opening an empty application: its volume was lost ([limits](docs/operations/upgrade.md#the-backup-before-each-upgrade)).
- **PostgreSQL 18.7.** The database image moves from 18.6 to 18.7, a [security release](https://www.postgresql.org/about/news/postgresql-187-1712-1616-1520-1425-and-19-rc-2-released-3442/). No export is needed; the database restarts once. An external PostgreSQL server is yours to update.
- The Core database gets migrations 015, 016, 020, 022 and 024, and the identity database gets migrations 005 and 006. Existing inventories and catalogs keep their access. Existing log events are sealed at the first start.
- Back up the Core database first: migration 020 stores each link between objects once, and going back means restoring the backup. If the two copies of a link differ, it stops, nothing is changed and the previous version starts again ([upgrade guide](docs/operations/upgrade.md)).
- `compose.yml` generates a new key, `identity/encryption-key`: back it up with the databases, like the connector key. With `deploy/compose.production.yml`, set `SCALENGI_AUTH_ENCRYPTION_KEY`; without it, nobody can turn on a second factor.

## 1.3.0 — 2026-12-21

### Added

- **Open sessions.** Mon compte lists the browsers where your account is signed in, with the browser, the address and when it was last used. Close one, or all the others at once. An instance administrator can close every session of a person, from Administration → Users. Each close is in the security log.
- **Audit log filters by period and by person.** Choose the last day, week or month, or two dates, and show only one person's actions from the detail of an event. The export holds exactly the filtered events, and its trace names the filters.
- The audit log now records a diagram added to a catalogue entry, a hierarchy import and the export of the inventories, and says what changed when a feedback is treated, a diagram moves among its siblings or categories are reordered.

### Changed

- **One Cargo workspace.** The Core and the identity service share one `Cargo.toml` at the root, one `Cargo.lock`, one `target/` folder and one toolchain file. The identity service moves to the 2024 edition, and the Core to uuid 1.29.3 like the identity service.
- **Large installations.** The Users and instance administrator screens no longer load every account of the installation: the identity service answers by pages, and the Core asks only for the accounts of the organization it shows.
- **Lighter live sessions.** People who keep a diagram open without moving no longer cause any traffic to the others. With 50 people on one diagram, the database load at rest falls about eight times.
- **Live editing behind one company address.** The live budget of one address rises from 3,000 to 15,000 requests a minute, so 50 people reaching the server through the same address are no longer cut off. Each member keeps their own limit of 1,500.
- **Typed organization writes.** Adding, changing and deactivating members, saving access roles, promoting instance administrators and single sign-on provisioning now read typed inputs in the Core instead of untyped JSON. A renamed or missing field no longer passes silently. Nothing changes for API clients.
- **Diagram editor split.** The editor's loading, presence, session checkpoint, RACI dock, record panel and presentation links are now separate hooks and components; the editor itself shrinks from 2,125 to about 1,660 lines. Nothing changes on screen.
- **Verbatim cloud and metamodel map.** Each now lives in the feature that shows it, with its texts in the interface catalogs and its style on the interface's colours. The former view registry, configuration and second dictionary are gone. Nothing changes on screen.
- **Accessible menus and lists.** The organization list, the RACI letter menu and the catalog or inventory scope of a link are real lists and menus for keyboards and screen readers: arrow keys, Home and End, typing to jump, Escape returns to the button. The organization list loads its code when it first opens. The inline style the component library tried to inject, refused by the CSP, is gone (ADR 0050).

### Fixed

- Another person's cursor and selection no longer vanish for an instant while their next position is being saved.

### Security

- The development tooling moves to semver 7.8.6, which fixes a slow regular expression advisory. The images never contained it.

### Upgrade

- The identity database gets migration 004, applied by the usual upgrade. A session opened before the upgrade is listed from its next use.
- Signed-in people stay signed in.

## 1.2.0 — 2026-12-15

### Added

- **External links on diagram elements.** An element can point to a work instruction, a form or any web page, next to its linked diagrams and inventory objects. Readers open it in a new tab, from the diagram or the presentation.
- **Copy, cut, paste and duplicate in the editor.** Ctrl C, X, V and D, Cmd on Mac, in one diagram or from one to another in the same browser. Shapes keep their contents, texts, styles and the links between them, and land under the pointer. Linked diagrams, inventory objects, external links and responsibilities stay with the original.
- **Security log.** Administration → Security log shows instance administrators who signed in, every refused sign-in and why, locked accounts, password, account and SSO changes, with the date, the author and the IP address. Filter, export to CSV, choose how long events are kept (365 days by default).

### Fixed

- A wrong password while linking an account to SSO now counts toward the account lock, like the other password checks.
- The documented restore empties the databases first, so going back to a backup no longer blocks the next upgrade.

### Upgrade

- The main database gets migration 011 and the identity database migration 003, both applied by the usual upgrade. The security log starts empty.
- Signed-in people stay signed in.

## 1.1.1 — 2026-12-14

### Added

- **HTTPS in one line.** `SCALENGI_DOMAIN=scalengi.example.org` in a `.env` file next to `compose.yml` starts an included Caddy proxy, with a Let's Encrypt certificate, or its own with `SCALENGI_TLS=internal`. Production settings turn on with it.

### Changed

- **Open Scalengi from another machine, with nothing to configure.** `compose.yml` now opens the port to the network, and sign-in works at whatever address you type, such as `http://192.168.1.50:8080`. This is plain HTTP, for a trial on an internal network.

### Fixed

- Signing in from another address than `localhost` no longer ends with "This session must be refreshed". In production, opening another address than the configured one says so on the sign-in screen.
- The editor, the forms and the copy buttons also work over plain HTTP on a local network.

### Upgrade

- With the new `compose.yml`, an existing one-machine installation becomes reachable from the network. To keep it on its own machine, write `SCALENGI_LISTEN=127.0.0.1` in a `.env` file next to it before you run `docker compose up -d`.
- `deploy/compose.production.yml` does not change.

## 1.1.0 — 2026-12-12

### Added

- **One published version, one draft.** Everyone opens the published version. Authors edit a single draft; publishing it, or the last approval, puts it in force.
- **Side-by-side comparison** of the published version with the draft, the proposal or an earlier version, with the list of changes.
- **Named approval workflows.** Several per catalogue, one to three steps in order or in parallel, with a default and a choice per category. Administrators can decide any step.
- **Automatic layout for BPMN.** One button next to the library choice tidies the diagram, left to right or top to bottom.
- **RACI matrix you can fill in.** Names instead of initials; a click goes to the element on the canvas; in edit mode, a cell adds a function or a person.
- **Aliases for functions**, up to five, found by search. The RACI matrix shows the first one.

### Improved

- The draft stays editable during approval. A change of meaning restarts the approval.
- Simpler rights: submit follows Edit, publish follows Manage, approve follows the workflow.
- Archived diagrams are read only; a manager brings them back to Published.
- Cursors and selections of other people show only while editing, and follow more smoothly.

### Fixed

- A validator who may not decide a step now sees why.

### Upgrade

- Back up first, then update as usual; the migrations run on their own. Reviews still open in 1.0 are closed, and their diagrams start with a draft.
- API: the `/processes/{id}/versions` routes are replaced by `/draft` and `/history`.

## 1.0.1 — 2026-12-10

A patch release with the fixes reported after 1.0.0. An existing installation upgrades as usual: download the new `compose.yml`, then `docker compose pull && docker compose up -d`. The one database migration is applied automatically.

### Changes

- **English by default.** A new installation starts in English; a browser asking for French or Spanish still gets that language. `SCALENGI_DEFAULT_LANGUAGE` (`en`, `fr` or `es`) sets the fallback for the sign-in screens and for organizations created through the API without a language. Existing organizations keep their language.
- **Native ARM images.** `core-api` and `identity-api` are published for `linux/amd64` and `linux/arm64`: Apple Silicon Macs and ARM servers run them without emulation. `compose.yml` no longer forces `linux/amd64`.
- **Scalengi Modeling 1.0.1**: link ends fixed, the selected element stays visible beside the properties panel.

### Fixes

- Diagram lists (catalog, search, home) check read rights once per request instead of once per diagram, so they stay fast in large catalogs with many hidden diagrams.
- Deleting an inventory object now gives the diagrams that linked it a new link revision, so their versions see the removed link.
- A public share no longer reloads the whole diagram every five seconds; it checks its link once a minute while visible.
- Links from a diagram element open in the diagram's organization, also in a new tab.
- Back and Forward restore the inventory search.
- The audit log names withdrawn versions instead of showing a raw code.
- New index on memberships by account.
- The runtime images use the Debian glibc update for CVE-2026-136270.

### Documentation

- The README explains the three one-shot containers (`secrets`, `core-migrate`, `identity-migrate`) that stop after each start, and how to sign in for the first time in a Codespace and after the install.

## 1.0.0 — 2026-12-07

First public release.

### Features

- **Diagrams in several notations**: BPMN, ArchiMate, C4, UML, GRAFCET, flowcharts, organization charts, capability maps and SIPOC, in one editor (Scalengi Modeling 1.0.0) with real-time collaboration, BPMN import and export, and a presentation mode that dives into linked diagrams.
- **Catalogs**: diagrams grouped by catalog and category, up to five levels with hierarchical numbering, Excel hierarchy import, and the notations each catalog allows.
- **Access rights**: access roles with renamable system roles, rights per catalog, category and diagram on four levels (View, Create, Edit, Manage), functions, per-inventory access, and readers who see only published content.
- **Versions and approval**: drafts, versions and restore; an optional approval circuit per catalog (or per category), with designated validators, separation of duties and automatic publication after the last approval; read-only public links to a published version.
- **Responsibilities**: RACI assignments on elements, by function, by user or both.
- **Inventories**: the objects behind the diagrams, described by an editable metamodel with typed fields and attribute groups, linked to diagram elements, and optionally synchronized from an OData source on a schedule.
- **Feedback**: comments on a diagram or an element, replies, votes and an analysis of what teams say.
- **Open data**: a read-only OData feed for Power BI or Excel with personal tokens, and a REST API described in OpenAPI.
- **Administration**: several organizations per installation, instance administrators, single sign-on with Microsoft Entra ID or any OpenID Connect provider (with just-in-time accounts and a default role), local accounts with a forced password change, an audit log with before/after details and retention, branding, notifications of new releases, and an interface in English, French and Spanish.
- **Demonstration data**: an optional fictitious industrial group when creating an organization.

### Operations

- Container images `core-api` and `identity-api` on a distroless base, running as a non-root user, with built-in health checks and auditable binaries.
- `deploy/compose.production.yml`: production stack behind an HTTPS proxy on the published images; one-shot services apply the Core and identity schemas on every start, so the same command installs and upgrades.
- One baseline database migration for 1.0.0.
- Security limits: bounded request bodies and live streams per account, diagram nesting depth, a storage quota per organization (`SCALENGI_STORAGE_QUOTA_MB`, 5 GB by default), absolute session lifetime and account locking. The Core closes connections whose request head does not arrive within 15 seconds and serves at most 2,048 connections at once; wrong current passwords count toward the account lock and end the session after five; archiving an entry closes its public links; the Core warns at startup when no trusted proxy is declared.
- `SCALENGI_CONNECTOR_KEY` is required in production: it encrypts the connector secrets stored in the database.
- One-command installation on one machine: download the release's `compose.yml`, then `docker compose pull && docker compose up -d` starts everything from the published images, generates the secrets and creates the administrator, whose one-time password is in `docker compose logs identity`. `scalengi-identity-api create-admin --email <address>` creates another administrator later; production uses it for the first one; the guide recommends keeping Scalengi on a private network, never exposed directly on the Internet.
