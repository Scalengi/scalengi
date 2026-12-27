# Working on Scalengi

Instructions for AI coding assistants and for people. Read
[PUBLICATION.md](PUBLICATION.md) first: everything here is public.

## Ground rules

- **Never write on GitHub on the user's behalf.** No comment, review, reply,
  label or issue edit. The only GitHub text an assistant writes is the title and
  description of a pull request the user asked for, once. Anything else is said
  to the user, who posts it if they want.
- Run `pnpm install` once so the Git hooks in `.githooks` are active, and install
  Gitleaks (`bash scripts/install-gitleaks.sh`). Never skip the hooks
  (`--no-verify`) and never push to `main`: open a pull request.
- Before you say a change works, run the checks in
  [CONTRIBUTING.md](CONTRIBUTING.md) that cover it, and say what you did not run.
  A green pipeline proves the checks passed, not that a screen behaves as intended.

- **A fix starts with a test that fails without it**, and the pull request shows both
  results. Each right is tested accepted and refused, across organizations.
- Never push, move or delete a tag, and never force-push a branch somebody else uses.
- Never describe a vulnerability in a branch name, commit, issue or pull request
  before its fix is released: tell the person privately.
- `scripts/guard.py` refuses the actions that are never right here. When it stops
  you, do what it says or ask the person; do not look for another way through.

## Before you touch a sensitive area

Each sheet is one page. Read it first, even for a small change:

| You are about to change | Read |
| --- | --- |
| a route, a query, a role, an export, a token | [docs/rules/access.md](docs/rules/access.md) |
| `db/`, identity migrations, a stored format | [docs/rules/migrations.md](docs/rules/migrations.md) |
| the extension contract or anything an extension calls | [docs/rules/extensions.md](docs/rules/extensions.md) |
| a test, a Git hook, a workflow | [docs/rules/tests-and-ci.md](docs/rules/tests-and-ci.md) |

Before a merge, a session that did not write the code reviews it with
[docs/rules/review.md](docs/rules/review.md). Work is finished when it meets the
[definition of done](docs/foundations/code-standards.md#definition-of-done).

A new rule goes in one of these sheets with its reason, for every assistant and for
people. If a machine can check it, write the check instead of the rule.

## Architecture

- Start with [START_HERE.md](START_HERE.md), then `python3 scripts/repo.py show <domain>`.
  Code rules: [docs/foundations/code-standards.md](docs/foundations/code-standards.md);
  layers: [docs/foundations/architecture.md](docs/foundations/architecture.md).
- Runtime APIs are Rust (`services/`). TypeScript is for the web application,
  contracts and test recipes. No Node backend.
- A change to domain boundaries, storage or the collaboration protocol needs an
  ADR in `docs/adr/`. Do not create a service only to move code.
- Every application unit is registered in `config/components.json` with its real
  checks. `pnpm check:architecture` checks imports and Rust boundaries.
- The diagram editor is the separate `@scalengi/modeling` package. The platform
  owns identity, permissions, storage and business links; the package owns the
  canvas, shapes and gestures. Never restyle or patch its internals here: fix the
  package and consume its release. Host styles stay inside
  `@scope ([data-scalengi-ui]) to ([data-scalengi-package])`.

## Security

Read [SECURITY.md](SECURITY.md) and [docs/pipeline.md](docs/pipeline.md) first.

- Permissions are checked on the server for every read, search, export and live
  session; the organization comes from the session, never from the request.
  Paginated searches filter by rights before the total and the `LIMIT`.
- PostgreSQL row-level security; the runtime role owns no table and runs no DDL.
  A new migration is a new file in `db/migrations` registered in
  `db/manifest.json`; a merged migration is never edited.
- Rust: no `unsafe`, no `unwrap` or `expect` outside tests, parameterized SQL only.
- Workflows: actions pinned to a commit, minimal permissions, a timeout, no
  masked failure. `pull_request_target` never touches pull request code.

## Interface

- Every visible string comes from the `fr`, `en`, `es` and `de` catalogs through `t()`, with the terms of the
  [glossary](docs/foundations/glossary.md);
  ESLint refuses literal text in JSX.
- Keep the existing Scalengi design; a substantial visual change needs an
  explicit request. Refresh the screenshots of changed screens in the same pull
  request.
- Element colours are neutral by default, except a documented notation
  convention declared by the package; colours chosen by the user always win.
