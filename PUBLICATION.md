# Publishing rules

Everything in this repository is public: files, commit messages, branch names,
pull requests, issues and discussions. These rules apply to people and to AI
coding assistants alike. `scripts/check-publication.mjs` enforces the ones a
machine can check, with the policy in `.github/publication-policy.json`; the
Git hooks run it before each commit and push, and CI runs it again.

## What never goes in

- Secrets, tokens, private keys, `.env` files, and any real customer or personal data.
- Absolute paths from a personal machine (a home folder) and names of private repositories or checkouts.
- Internal milestone numbers. Describe the change itself.
- Names of third-party tools used as inspiration. Describe the behaviour in Scalengi's own words.
- Code, icons or shapes copied from other products. Anything taken from elsewhere needs its source, its licence and a test.
- Research notes, audits, plans and agent transcripts. They stay private.

## How a change lands

1. Work on a branch; `main` only changes through a pull request, and every
   required check must pass. Nobody bypasses this, maintainers included.
2. One subject per pull request. The description says what changes for a
   user or a host, how it was checked, and what was not verified.
3. Squash merge. The pull request title becomes the commit on `main`, so
   write it as a sentence a reader of the history understands.

## Exceptions

An exception to the policy goes in `allow` in `.github/publication-policy.json`
with the rule, the narrowest path or text, and a reason. Review the list every
quarter.

## Setting up the hooks

`pnpm install` points Git to `.githooks`. To set it up by hand:
`git config core.hooksPath .githooks`. Install
[Gitleaks](https://github.com/gitleaks/gitleaks) so secrets are caught before
they leave your machine.
