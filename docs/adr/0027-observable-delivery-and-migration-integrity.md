# ADR 0027 — Observable delivery and migration integrity

Status: accepted within the consolidation scope requested on 2 November 2026.

The platform keeps its services and boundaries. Application handlers are grouped by domain without changing the shared transaction. Web facades stay public and the internal composition is split by responsibility.

A canonical migration manifest, with SHA-256 checksums, replaces the duplicated operator lists. Historical migrations stay unchanged. The operator checks the local checksums and records the applied ones; older installations require an explicit adoption after the historical schema has been checked. No DDL under the runtime role.

The client address can come from a header only when the TCP peer belongs to the explicit list of trusted proxies. That proxy must overwrite X-Forwarded-For with a single address. The default configuration ignores the headers. Application budgets stay local to an instance; global network quotas belong to the deployment's entry point.

HTTP and identity events expose stable operation names, status, duration and correlation identifiers. No body, credential, cookie or URL carrying parameters is logged. A disposable stack recipe uses the real images and identity; its synthetic sessions are never published in the artefacts.

Release preparation checks the assembled images before publishing a complete candidate. Promotion uses verified immutable digests, without a rebuild. Going to production remains conditional on the installation's own hosting, operator secrets and recovery recipe.
