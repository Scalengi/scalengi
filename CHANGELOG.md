# Changelog

All notable changes to Scalengi are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Changes

- **One draft and a published version.** A diagram no longer has saved versions to capture by hand. Its current document is the draft. Without an approval workflow, a manager publishes it. With one, an author submits it, and the last approval publishes exactly the revision that was submitted. The draft stays editable during approval. Its actions live in the validation menu (see below); the versions in force are listed in the side panel, where a version opens its comparison with the published one.
- **Changes.** Authors and managers can list what the draft changes compared with the version in force: shapes and links added, removed or changed, with renamed labels, responsibilities and links. A shape that was only moved or resized is listed apart, as a layout change. API: `GET /processes/{id}/changes`.
- **Published version first.** Everyone opens a diagram on its published version, authors included. Authors and the validators of an open proposal see a one-line banner with who changed the draft last, Compare and Edit the draft. Public links and links between diagrams keep showing the published version.
- **Compare side by side.** Compare splits the canvas in two, in the page: the published version on the left, read-only and labelled, and the draft, the proposal or an earlier version on the right. Removed elements are outlined on the left, added ones on the right, changed ones on both. The right panel lists the changes; a click centres both sides on the element. Narrow screens switch sides with tabs. API: `GET /processes/{id}/changes?version=` compares an earlier version in force.
- **Editing during approval.** The draft stays editable while it is in approval. A change of meaning (label, type, connection, property, responsibility, link, name, description or category) replaces the proposal and starts the approval again at the first step, notifying it; a plain move or resize changes nothing in the approval. Without the author-may-approve option, those who changed the meaning cannot approve and the backup validator takes the step. Migration 004 adds the contributors of a round.
- **Review the proposal.** When a proposal waits for them, validators see a dot on the validation stamp; the menu opens the review: the approval workflow on one line (one bubble per step, with who approved it or who it waits for; the full text on hover), the comparison side by side, the reason and Send back or Approve, above the list of changes. A decision names the proposal it is about: if the proposal was replaced meanwhile, it is refused, the review stays open on the new proposal and says so. Validators who only read see the proposal and the version in force it is compared with, not the draft or the history. Readers see none of it.
- **Named approval workflows.** A catalogue can hold several named workflows, each with one to three steps, designated and backup validators, and the two separation options. One of them is the catalogue's default, or none. In the Categories tab, each category follows the default, uses another workflow or has no approval. The advanced options and the reminder delay are gone. API: `GET|PUT /catalogs/{id}/validation` now carries `defaultWorkflowId`, `workflows` and `categories`. Migration 005 turns each existing circuit into a workflow.
- **Simpler version rights.** Submitting and withdrawing follow the right to edit the diagram, publishing without a workflow follows Manage, and approving follows the designation in the workflow. The former "Manage versions" right is now "Restore a version" and only covers putting an earlier version back into the draft. The Edit level no longer includes it; existing roles keep their rights.
- **Published and draft, plainly.** « Actif » is now « Publié ». Without an approval workflow, reading and editing share one document. Under a workflow, one badge at the top left says what the canvas shows (published, draft or in approval) and switches between the published version and the draft in reading mode. Fixed: a diagram could no longer open after editing its draft and coming back.
- **Restore without a workflow.** A manager restoring a version publishes it at once; the versions table says which version it came from. Someone who edits without managing puts the content back, and a manager publishes it. The restore window says which of these happens.
- **Comparison.** Changed shapes are framed and labelled inside the canvas, at the scale of the diagram; the changes are listed in a compact table (change, element).
- **Delete a version.** Administrators delete an old version from the history, from its comparison; it stays in the audit log.
- **Archived diagrams.** Archiving drops the draft and withdraws a proposal in approval; an archived diagram is read only, takes no decision, and only managers bring it back to Published. Its deletion, when allowed, sits next to « Remettre en publié »; it offers no draft, comparison or edit mode.
- **Versions table.** The versions are listed in a compact table; an earlier version opens its comparison, where it can be restored with a reason, and the version in force opens the comparison with the draft.
- **Draft only when it differs.** « Draft in progress » shows only when the content differs from the version in force (diagram, responsibilities, links or record), not after a write that left it as it was, such as archiving and bringing back.
- **Validation menu.** A stamp button, in reading and edit modes, opens a compact menu above the toolbar: the workflow chain as numbered bubbles (validators in a tooltip) and icon buttons to submit, compare and list all versions. Restoring a version under a workflow submits it for approval at once; during approval the restored content becomes the proposal. Comparing the draft with the published version offers no action: it is only a comparison.
- **Collaboration.** Presence (who edits, their cursors and selections) shows only in edit mode; someone reading is neither shown nor counted, with or without a workflow. Remote cursors follow more smoothly: updates are sent and relayed sooner.
- **API.** `GET|POST /processes/{id}/versions`, `…/versions/{version}/transitions` and `…/versions/{version}/review` are removed. Their replacements are `GET /processes/{id}/draft`, `POST …/draft/submit|publish|withdraw|decisions` and `GET /processes/{id}/history[/{version}]`. Restore and frozen links move under `/history/{version}`. See ADR 0043.
- **Upgrade.** Migration 003 keeps the published and superseded versions as the history. Reviews still open in 1.0 are closed, and their diagrams start with a draft in progress. Migration 008 leaves out of the "awaiting your decision" lists the validators who changed the proposal's meaning, as the server already refused their decision.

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
