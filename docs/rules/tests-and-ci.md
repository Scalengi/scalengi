# Rules: tests and CI

Read this before touching `tests/`, a `*.test.*` file, `.githooks`, `.github/workflows` or a script they run. Background: [pipeline](../pipeline.md), [running the tests](../foundations/running-workspace.md).

| Rule | Why | Checked by |
| --- | --- | --- |
| A fix starts with a test that fails because of the defect. | A test written after the fix may pass without it, and the defect returns unseen. | review, with the evidence below |
| A test never replaces the check it is about with a success. | It would pass with the check removed. | review |
| Never remove, skip or loosen a test, a threshold or a check to get a green result. If one is wrong, say so and let the person decide. | Green would no longer mean anything. | `scripts/check-protections.py`, then a maintainer |
| No retry or longer wait to hide a test that fails now and then: find the cause. | The cause is often a real race, that users meet too. | review |
| Wait for a state, not for a duration. | A fixed delay is too long here and too short in CI. | review |
| Tests use throwaway databases, with fictitious people. Never an instance that holds someone's data. | Recipes delete what they find. | the test port, `scripts/guard.py` |
| A new test file runs in a CI recipe. | A test nobody runs protects nothing. | `tests/pipeline/test_series.py` |
| Changed lines are run by a test, and no component falls below its floor. | Untested code breaks without anyone knowing. | `scripts/coverage.py` |
| Actions are pinned to a commit, with minimal permissions and a timeout; no failure is masked; `pull_request_target` is not allowed. | A workflow holds the project's keys. | `scripts/control.py` |

## Show that the test proves the fix

1. Write the test and run it on the code as it is. It fails, for the reason in the report and not for a typo.
2. Fix. Run it again: it passes.
3. Put both results in the pull request: the command, the line that failed, the line that passed.

If the fix came first, undo it for a moment (`git restore --source=origin/main -- <fixed files>` once the work is committed), run the test, then bring it back.

When a defect cannot be reproduced by a test, say why in the pull request and describe how it was checked.
