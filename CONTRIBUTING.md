# Contributing to Scalengi

Thank you for your interest. This guide says how a change lands and what it must pass.

## Before you start

- **Everything starts in [Discussions](https://github.com/Scalengi/scalengi/discussions).** Ask for help or report a bug in Q&A, and propose a feature in Ideas, so we can agree on the approach before anyone writes code. There is no public issue tracker: the maintainers track agreed work themselves. Pull requests are opened by the maintainers for now; others are closed automatically with a pointer here.
- **Contributor License Agreement.** Scalengi is distributed under the Business Source License, then the AGPLv3. To keep that possible, every contributor signs the [CLA](CLA.md) before a first pull request is merged: one comment on the pull request.
- **Larger changes.** A change to domain boundaries, storage or the collaboration protocol needs an ADR in [`docs/adr`](docs/adr).
- **Security issues** follow [SECURITY.md](SECURITY.md), never a public discussion.
- **Everything here is public.** Read [PUBLICATION.md](PUBLICATION.md).

## Set up

Requirements: Node 24.21, pnpm 10.32, Rust 1.100 (pinned in `rust-toolchain.toml`), Python 3 and Docker.

```bash
pnpm install --frozen-lockfile   # also activates the Git hooks in .githooks
bash scripts/install-gitleaks.sh  # the pre-commit hook needs it
pnpm -r build
```

To run the whole application locally, use `python3 scripts/quickstart.py`. The development workflow with PostgreSQL and the identity service is in [Running the workspace](docs/foundations/running-workspace.md).

## Checks

A pull request passes these before review:

```bash
node scripts/check-publication.mjs
pnpm lint
pnpm typecheck
pnpm test
pnpm check:architecture
pnpm check:contracts
cargo clippy --locked --workspace --all-targets -- -D warnings
make check
```

Changes to the API, permissions or storage also pass the PostgreSQL integration tests (`python3 scripts/test-workspace.py --base`).

## Code rules

The full rules are in [Code standards](docs/foundations/code-standards.md). Rights, migrations, extensions, and tests and CI each have a one-page sheet in [`docs/rules`](docs/rules): read it before touching the area. The rules most often missed:

- **Rust:** no `unsafe`, no `unwrap` or `expect` outside tests. SQL is parameterized; user input is never interpolated.
- **Permissions:** checked on the server for every read, search, export and live session. The organization comes from the session, never from the request.
- **TypeScript:** strict mode, no `any`.
- **Interface text:** every visible string comes from the `en`, `fr`, `es` and `de` catalogs in `apps/web/src/shared/i18n/messages`. ESLint refuses literal text in JSX. Use the terms of the [glossary](docs/foundations/glossary.md).
- **Styles:** host styles stay scoped to Scalengi and never restyle the diagram editor's internals.
- **Migrations:** a new SQL file in `db/migrations`, registered in `db/manifest.json` with its checksum. A merged migration is never edited.
- **Upgrades:** every release must upgrade an installation of the previous one. A migration only adds to what the previous release wrote: it never assumes an empty database, and it keeps working when several releases are skipped at once. The release runs `scripts/test-upgrade.py`, which installs the previous release from its published `compose.yml`, fills it with the demonstration data, upgrades to the new images and checks that nothing was lost.

## Pull requests

- One topic per pull request, with tests for the behavior it changes. A fix comes with a test that fails without it; show both results.
- Say what you did not verify, and what you decided without asking.
- Describe what changes for the user and how you verified it.
- Screenshots for visible changes, in light and dark themes.
