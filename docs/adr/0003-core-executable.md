# ADR 0003 — Executable core without integrations

7 October 2026. Accepted as part of the request to create the core. No historical capability migrated.

Four components: Zod runtime contracts, a pure module registry, a Fastify API and a React/Vite shell. The registry is empty in the current composition. A strict `coreApiVersion: 1` contract, unique IDs and independent snapshots; it neither downloads nor runs a plugin and grants no right.

The API owns startup, configuration and shutdown; only health and public metadata are exposed. No fake authentication, temporary database, empty identity service or unprotected business API. Identity, authorization and persistence will be dedicated steps before any customer data. Future module declarations must be public metadata; their authorization rules stay on the server.

Vite provides an initial shell with no current need for SSR, on the same origin as the API at runtime and with a local proxy in development. This choice does not change the historical Next frontend; future SSR needs will trigger a review. Future integrations reuse the host's React, never a second copy embedded by a module.

Node 24.21.0 LTS and pnpm 10.32.1 pinned; TypeScript 5.9.3 chosen within the range the linter supports. One lockfile, explicit exports, strict types and AST analysis of imports. No import of Modeling, Views or Inventory. The so-called baseline and parity tests cover the new empty core, not product parity with the existing application.

A non-root image ships the API and the shell's assets. Compose listens on loopback only, with a read-only file system and capabilities dropped. The libraries and the shell are not published separately; the pipeline registry distinguishes checked components from publishable images. No image pushed and no release created in this step.

Review: first business capability, SSR need, first access rights, new module dependency or persistence. Do not confuse the readiness of this stateless core with the readiness of a platform that hosts data.
