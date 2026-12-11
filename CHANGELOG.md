# Changelog

All notable changes to Scalengi are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- **One draft, one published version.** Everyone opens a diagram on its published version; authors edit one draft, and publishing (or the last approval) makes it the version in force.
- **Compare side by side.** The published version on the left, the draft, the proposal or an earlier version on the right, with the list of changes.
- **Named approval workflows.** Several workflows per catalogue, one to three steps each, a default and a choice per category; steps can run in series or in parallel.
- **Decide as an administrator.** An administrator can decide any step in place of its validators; the history and the audit log say so.
- **Review panel.** Validators see a dot when a decision waits for them, review the proposal side by side and approve or send it back; a refusal says why.
- **Aliases for functions.** Up to five other names per function, found by search; the RACI matrix shows the first one.
- **RACI matrix you can fill in.** Names instead of initials, a click selects the element on the canvas and brings it into view, and in edit mode a cell adds a function or a person.

### Improved

- The draft stays editable during approval; a change of meaning restarts the approval at the first step.
- Simpler version rights: submit follows Edit, publish follows Manage, approve follows the workflow.
- Archived diagrams are read only; a manager brings them back to Published.
- Presence and cursors show only in edit mode, and follow more smoothly.

### Fixed

- A diagram could no longer open after editing its draft and coming back.
- « Draft in progress » no longer shows when the content is the same as the version in force.
- The validators who changed the proposal no longer see it in their « to approve » list.

### Upgrade

- Migrations 003 to 010 run on their own. Reviews still open in 1.0 are closed and their diagrams start with a draft.
- API: the `/versions` routes are replaced by `/draft` and `/history` (ADR 0043). Details in the API reference.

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
