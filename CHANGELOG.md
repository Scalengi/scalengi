# Changelog

All notable changes to Scalengi are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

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
