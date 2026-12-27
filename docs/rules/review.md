# Review by a second session

Before a merge, an assistant session that **did not write the code** reviews it. It can be any model: give it this page and the pull request, not the author's conversation or opinion, which would become its own.

It reads the code and runs tests. It changes nothing in the branch, posts nothing on GitHub, and hands its review to the person.

## What to look at

Read the sheets of the areas touched ([access](access.md), [migrations](migrations.md), [extensions](extensions.md), [tests and CI](tests-and-ci.md)), then the whole diff and the code it calls.

1. **Rights.** Who can now read or change something they could not? Another organization?
2. **Data.** What can be lost, overwritten or half written: two people at once, a retry, a failure in the middle?
3. **Migrations.** What happens on a large, old or inconsistent database?
4. **Hollow tests.** Would each new test fail without the change? Undo a line that matters and look.

Then name the **three main risks** of the pull request, and for each one try to write a test that fails.

## What to hand over

```text
Commit reviewed: <full SHA>
Reviewer: <tool and model>

Risk 1: <what could go wrong, for whom>
Test tried: <command, and what it showed>
Finding: confirmed | not confirmed | not tested, because …
Where: <file:line>
(the same for risks 2 and 3, then any other finding)

Not looked at: <what the review leaves out>
```

- A finding with a failing test is a fact. The others are opinions, and many will be wrong: the author checks each one before changing anything, and says why it is set aside.
- "Nothing found" is a valid result. Do not fill the list.
- The review covers the commit it names. A later commit that changes behaviour needs another look.
