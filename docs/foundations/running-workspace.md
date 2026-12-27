# Development and integration tests

Use the versions pinned by `.node-version`, `package.json` and `rust-toolchain.toml`. Docker with Compose and Python 3.9 or later are also required.

## Build

```sh
pnpm install --frozen-lockfile
pnpm build
cargo build --locked --manifest-path services/identity-api/Cargo.toml
```

To explore the application with real sign-in and optional demonstration data, run `docker compose up -d --build` from the root (see the README). It creates its own containers and volumes; it serves plain HTTP on the local network, and HTTPS if you set `SCALENGI_DOMAIN` (see the [README](../../README.md#https-in-one-line)).

## Run the integration tests

The test database uses port 5458. It is separate from development data and from `compose.yml`. Every organization and account created by the tests is fictitious.

```sh
python3 scripts/prepare-database.py
docker compose --env-file .tools/postgres.env -p scalengi-workspace-test -f deploy/compose.database.yml up -d --wait
python3 scripts/test-workspace.py --base
python3 scripts/restore-workspace-test.py --core-only
pnpm exec playwright install chromium
python3 scripts/test-workspace.py --base-browser
```

`--base` runs every file of `services/core-api/tests/integration`: a new file needs no registration. `make check` fails when a test file belongs to no series, or when a test is skipped or focused.

`role-matrix.test.ts` tries every operation of `protocol/routes.json` with each access role, a suspended member, a member the resource was not shared with, the administrator of another organization and no session, then checks that nothing changed. It also reads every organization table with the database role of the application, to prove the isolation rules hold without the API. A new operation fails there until `role-matrix.json` names the roles it is open to. Read that line in review as you would read the permission itself.

The base recipe checks migration adoption and checksum rejection, access isolation, concurrent updates, diagrams, versions, inventories, feedback and demo data. It runs at most two test files at once to bound simultaneous PostgreSQL pools. Tests inside a file still exercise concurrent users and requests.

To run the complete public browser recipe:

```sh
python3 scripts/test-workspace.py --browser
python3 scripts/test-workspace.py --recipes
```

`--all-browser` runs the checks of `--base-browser`, `--browser` and `--recipes`, once each; CI adds `--shard=1/3` to share them between machines. On one machine, run one share at a time: some checks use the same port.

`--recipes` runs every feature recipe (rights, approval circuit, inventories, OData, settings, audit log…) one after the other and lists the ones that failed; each can also run alone, for example `--role-gating-browser`. The recipes write their screenshots under `reports/screenshots/`, which Git ignores.

The identity recipe has its own disposable PostgreSQL project and tests real sessions, OIDC with an isolated provider, migration and recovery:

```sh
python3 scripts/test-identity.py --container
```

Only remove the test volume after the recipes are finished:

```sh
docker compose --env-file .tools/postgres.env -p scalengi-workspace-test -f deploy/compose.database.yml down -v
```

## Develop with persistent local data

Use separate development projects and ports. Start PostgreSQL, apply migrations with the operator role, then run identity and Core with their limited runtime roles. See [Identity operations](../operations/identity-postgresql.md) and [Migration integrity](../operations/migrations-and-logs.md). `scripts/dev-workspace.py` starts the native Core, and the Web application uses Vite during development.

Never point a test recipe at a development or production database. The runtime neither owns tables nor runs schema migrations. Follow [Operations](../operations/exploitation.md) for deployment, HTTPS and coordinated backup and recovery.
