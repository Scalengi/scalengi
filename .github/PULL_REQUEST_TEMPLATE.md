## Need and result
Describe the journey before and after, the capabilities concerned and the exit criteria.

## Security of the change
Who can read or modify? Which organization, which data, and who must never see it?

## Evidence
For a fix, the test that shows it: the command, the line that failed before, the line that passes after.

- [ ] Lint, types, tests, build, dependencies and contracts pass.
- [ ] Organization isolation and revocation tested on the HTTP endpoints concerned.
- [ ] Behaviour changes are intended and explained.
- [ ] Migration, backup/restore and rollback handled if data changes.
- [ ] ADR added if a domain boundary, storage or collaboration changes.
- [ ] No secret, customer data or sensitive content in artefacts or logs.

Write "not applicable", with a reason, for each check outside the scope.

## Not verified
What was not run or looked at: a browser, a language, a deployment mode, a real identity provider…

## Choices made without asking
What the request did not say and was decided along the way, so that it can be changed. "None" is an answer.
