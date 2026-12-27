# Scalengi pipeline

Registered components: contracts, web app, Rust Core and Rust identity (`config/components.json`). Two application images are published: `core-api` and `identity-api`.

## Pull request checks

The CI workflow runs with `contents: read`, without production secrets or persisted Git credentials. Trivy is installed from the official GitHub archive with a pinned SHA-256 and bounded network retries. Actions are pinned by SHA; runtimes, tools and dependencies are locked. `gate` requires every job to succeed, including when one fails or is cancelled.

- `foundation`: build, lint, types, contracts, Rust/TS AST boundaries, styles, migration manifest and checksums, versions and the real checks of each component. Every license of what ships is checked on each change; `THIRD-PARTY-NOTICES.md` is regenerated when `VERSION` changes, and the release refuses a file that does not match the lockfiles.
- Core edition ([ADR 0030](adr/0030-open-core-and-compiled-extensions.md)): `build:core`, clippy and Rust tests with `--no-default-features`; the `workspace` job replays `--core-edition` and `--core-browser` on the Core binary.
- `secrets`: Gitleaks on the history.
- `security`: Trivy on sources, configuration and secrets; HIGH and CRITICAL block.
- `identity`: real PostgreSQL identity, sessions, OIDC, restore and several instances.
- `workspace`: throwaway PostgreSQL, migrations, drift refusal, cross-organization rights, concurrency, browsers and restore. Five series run at the same time, each on its own machine with its own database: `integration` (`--base` runs every integration file, then the restore), `editions` (sign-in with the real identity service, open core edition) and three shares of `--all-browser`, which runs every browser check once (several users and tabs, editor, rights, circuit, inventories, OData, settings, audit…) and lists all failures. `tests/pipeline/test_series.py` refuses a test file that no series runs, and shares that forget a check.
- `coverage`: see [Test coverage](#test-coverage).
- `container`: full non-root images, real identity, HTTPS and trusted proxy, secure cookies, CSRF, isolation and revocation; passive ZAP scan, anonymous then authenticated, with proof that the session was recognized. Any unaccepted ZAP alert fails; redacted reports are kept 14 days.

The Rust cache is keyed on OS, architecture, compiler and lockfiles. It speeds up checks; publishing rebuilds images without cache. No `pull_request_target`, hidden failure or fake test.

The `Publication` workflow applies `.github/publication-policy.json`, looks for secrets in the history, reviews new dependencies, and runs zizmor, which looks for weaknesses in the workflows and the Dependabot settings (`actionlint`, in `foundation`, only looks for mistakes).

Only accounts with write access, Dependabot included, can open a pull request: this is the repository setting "Pull requests: collaborators only", not a workflow.

### Test coverage

The summary of each run gives the share of lines that a test runs, for the Core, the identity service and the web application, and the changed lines that no test runs; GitHub also shows the first ones on the pull request.

- **What counts.** Rust: unit tests, and integration tests against a server built to record its lines. Web: unit tests, and browser checks through the source maps of the build. The Rust lines run by a browser check only are not counted, nor is test code. SQL migrations, contracts and scripts are not measured.
- **Floors** (`config/coverage.json`): a component below its floor fails. Raise a floor when the measure has clearly gone up; lowering one waits for a maintainer, like any [lowered protection](#lowered-protections).
- **Changed lines**: at least 80 % must be run by a test. `"blocking": false` makes this a warning, for the first pull requests; set it to `true` to refuse them.

A line that runs is not a line that is checked: coverage finds what no test touches, not a test without assertions.

To measure locally: `bash scripts/install-llvm-cov.sh`, `rustup component add llvm-tools`, then the commands of the `identity` and `workspace` jobs, and `python3 scripts/coverage.py check --base origin/main`.

### New packages

A version is not used on the day it comes out: most compromised packages are found and withdrawn within days. pnpm refuses a version published less than three days ago (`minimumReleaseAge` in `pnpm-workspace.yaml`), and Dependabot proposes a version after seven days, for npm, Cargo, Docker and GitHub Actions. Dependabot security updates do not wait. For an urgent fix made by hand, list `name@version` and its advisory under `minimumReleaseAgeExclude`, and remove the line once the three days have passed.

pnpm checks the age when it chooses a version, not when it installs from the lockfile. Cargo has no such setting: only Dependabot waits for it.

### Lowered protections

A pull request can turn the CI green by removing a test, skipping one, accepting a flaw or dropping a step. `scripts/check-protections.py` compares it with main and lists removed tests and assertions, skipped tests, silenced rules, masked failures, steps gone from the workflows and hooks, new exceptions, rights opened to more roles, lower coverage thresholds, and younger packages. Try it before pushing: `python3 scripts/check-protections.py`.

When the list is not empty, `gate` waits for a maintainer to approve the `lowered-protections` environment. The list is in the summary of the run. The approval is for that run: a new commit asks again. The check fails if the environment requires no approval or lets administrators skip it.

The script counts, it does not understand: a test emptied of its meaning with the same number of assertions passes. The scripts that judge come from main, but the workflow that calls them comes from the pull request, so a change to `ci.yml` still needs to be read. And an approval proves a person agreed only if nobody else, an AI assistant included, can use that person's GitHub account.

Merging requires a pull request, an up-to-date branch and `gate`.

## Before the pull request

- The Git hooks in `.githooks` run on each commit and push: publication policy, merged migrations, repository checks, Gitleaks.
- `scripts/guard.py` stops an AI assistant before an action that is never right here: skipping the hooks, pushing to `main` or a tag, bypassing the required checks, commenting on GitHub or approving a publication on someone's behalf, making a release by hand, editing a merged migration, deleting a default database. The rules are in the script, the same for every assistant; the assistant's settings call it before each action, in sessions opened in this repository. It catches mistakes and can be worked around: the locks are the CI and the rules of `main`.

## Delivery

`Release` is started manually on main, with a channel: `candidate` or `stable`. A new validation runs before publishing permissions are granted; the publishing job then waits for the `release` environment, whose required reviewers decide who may publish. The validation stops at once when that environment requires no approval or lets administrators skip it. BuildKit rebuilds the images on pinned bases with provenance and SBOM and pushes them **by digest only**; Trivy scans each digest, Cosign signs and then verifies the exact workflow identity. The HTTPS stack and ZAP run **on those same digests**. Only then are tags added to those digests, without rebuilding:

- `candidate`: image tag `<VERSION>-rc.<n>` and prerelease `v<VERSION>-rc.<n>`, n counting that version's candidates from 1;
- `stable`: image tags `<VERSION>`, `<MAJOR>.<MINOR>` and `<MAJOR>` (the moving tags never go back to an older release) and release `v<VERSION>`, whose notes are the version's section of `CHANGELOG.md`. A version already released is refused.

The release also attaches `compose.yml` and the Helm chart, `scalengi-chart.tgz`, both pinned to its images.

`python3 scripts/test-helm.py` installs the chart on a throwaway k3s cluster in Docker and checks the installation, HTTPS, the upgrade and an external database. It is run by hand for now; `make check` renders the chart.

An interrupted run leaves untagged digests only, which nothing installs. The release with `release-images.json` identifies a validated set. No `latest` tag and no automatic deployment.

### A flaw without a fix

Trivy stops a release, candidate or stable, on any HIGH or CRITICAL flaw, even one that has no fix. A maintainer can accept one flaw in `config/security-exceptions.json`, in a reviewed pull request: its CVE, the exact version of the package, **one release**, the reason, the owner and a review date at most 90 days away. Everything else still stops the release, and so does an entry that is past its date or written for another release.

So before every release:

1. look for a fix of each listed flaw ([Debian tracker](https://security-tracker.debian.org/tracker/), then a new digest of the base image in both Dockerfiles);
2. if there is one, update the image and remove the entry;
3. if there is none, the maintainer decides again, and the entry takes the new release and a new date.

`Security watch` reads the same list, for the images already published. An accepted flaw is shown with its review date and leaves the watch green. The watch turns red for any other flaw, when a fix exists, and on the review date. It stays red, and GitHub sends its message each day, until the flaw is fixed or accepted. What was accepted for a release is also read in the commit that release was built from, so preparing the next release changes nothing for the images people run.

## Monitoring

`Security watch` checks pnpm dependencies daily (from moderate), the Cargo lockfile, the sources and the images of the latest stable release, and of the latest candidate until its version is released. `DAST isolated` also replays the scan on Tuesdays and on demand. Dependabot proposes updates each week, compatible ones grouped by ecosystem and major ones apart; they go through the same checks.

Trivy and dependency audits do not replace semantic SAST or a penetration test. The ZAP scan is passive and fed by synthetic flows; it does not cover every interactive gesture.

## Reproduce

Node 24.24.0, pnpm 10.32.1, Rust 1.100.1, cargo-audit 0.22.2 and Docker Compose; Python 3.9+ (3.12 in CI). `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm check:contracts`, `pnpm check:architecture`, `make check`, then `python3 scripts/check-components.py`. `python3 scripts/dast.py` builds and destroys its isolated stack; never give it customer data. Other tests and prerequisites are described in the development and operations guides.

ZAP makes no request of its own during a scan: `config/dast.json` pins the image by digest and its beta passive rules by SHA-256, and the scan fails when those rules are not loaded. Update both together, from the add-on list of the same ZAP version.

ZAP sources: [official baseline](https://www.zaproxy.org/docs/docker/baseline-scan/) and [official hooks](https://www.zaproxy.org/docs/docker/scan-hooks/). [Decisions and limits](adr/0027-observable-delivery-and-migration-integrity.md), [versioning](versioning.md), [operations](operations/exploitation.md).

## Identity and SSO test

`python3 scripts/test-sso.py` runs in the CI and release workspace jobs, after building and preparing the throwaway Core database on 5458. It uses a separate PostgreSQL identity database on 5460, two Rust processes and an ephemeral IdP. It checks anonymous and cross-organization refusals, private resources, the split between global and business roles, CSRF, secret confidentiality, the code/PKCE/nonce flow, single-use callback, provider changes, revocation and explicit linking. A second recipe on an empty identity database checks the security log, from the sign-in to the screen. It does not certify a Microsoft tenant, its MFA or the final HTTPS deployment.
