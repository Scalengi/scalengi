# Running the core

Node **24.21.0**, pnpm **10.32.1**, Rust (pinned in `rust-toolchain.toml`) and Python 3.9+ for the foundation checks. Versions are in `.node-version` and package.json; dependencies are pinned in pnpm-lock.yaml and the Cargo lockfiles.

## Development

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:3000; the API listens on http://127.0.0.1:4000. `bash scripts/dev-core.sh` also uses the local `.tools` runtimes if they are installed on this machine. Both processes stop with Ctrl+C. `pnpm dev` first builds the contracts; changes to that package require a rebuild and a restart. The applications use their own watcher.

## Checks

```sh
pnpm build
pnpm lint
pnpm check:architecture
pnpm check:contracts
pnpm typecheck
pnpm test
pnpm audit --audit-level=high
make check
python3 scripts/check-components.py
```

Import analysis parses TypeScript with its AST: only public interfaces between workspaces, no relative imports across components, no Node imports in pure sources, no computed imports, other domains through their `public.js`. It is neither a semantic security scanner nor a Rust analysis. Types and the linter complement this check.

## Built runtime

For a local hardened image of the core alone:

```sh
docker compose -f deploy/compose.core.yml up --build -d --wait
# http://127.0.0.1:8080
docker compose -f deploy/compose.core.yml down
```

This core-only mode uses no business volume. The workspace mode with PostgreSQL has its [own guide](running-workspace.md), and production has [its guide](../operations/production.md).

## Contracts and composition

`packages/contracts/src/public.ts`: manifests and the v1 platform response, validated at runtime. `services/core-api/rust/composition.rs` composes the dependencies; the `protocol/routes.json` manifest defines the routes of the Rust server and of the OpenAPI. `apps/web/src/extensions/installed*.ts` lists the modules compiled into each edition explicitly.

To add a package later: pinned version and integrity, compatible contract, manifest registered in the composition, explicit host feature or adapter, server authorization, tests of the journey, updated boundaries and map. A manifest is never a permission and never loads remote code.

Core-only routes: `GET /health/live`, `GET /health/ready`, `GET /api/v1/platform`. Health covers this process with no persistent dependency; the shell shows that a connection is required. Business journeys are enabled only when `DATABASE_URL`, `IDENTITY_URL` and `PUBLIC_ORIGIN` are configured together; see [the workspace guide](running-workspace.md). Missing business routes answer 404. No account, organization, secret or customer dataset is exposed.

Configuration: `NODE_ENV` (development/test/production), `HOST` (127.0.0.1 by default), `PORT` (4000), `RUST_LOG`, `WEB_ROOT` (absolute path to the built assets, optional). Invalid inputs are refused without printing their value. No `.env` file is loaded implicitly. In a container, `HOST=0.0.0.0` and the port is published on loopback by Compose.

The OpenAPI 3.1 contract is generated from the runtime schemas into `docs/contracts/core-openapi.json`; `pnpm check:contracts` detects drift. After an intended change, rebuild the contracts and run `node scripts/core-openapi.mjs --write`, then review the diff. Each running instance serves it at `GET /api/v1/openapi.json`.
