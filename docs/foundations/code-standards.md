# Code rules and definition of done

## Readability

A file carries one identifiable responsibility; explicit names, limited public exports, precise imports. Comments explain why and the invariants, not a line-by-line paraphrase. No feature hidden in the initialization of an import. Keep barrels for a controlled public API; no cascading re-exports.

Strict TypeScript; avoid `any` and casts that bypass validation; `unknown` for untrusted input. Rust: errors propagated explicitly, no `unwrap` on network or storage input. A write the Core reads field by field takes a typed input: `Protocol::typed` checks the contract schema, then deserializes into a struct with `deny_unknown_fields` (see `modules/organization/inputs.rs` and `modules/documents/inputs.rs`); `serde_json::Value` stays for diagrams and pass-through payloads. Formatters and linters defined per runtime, exact versions and lockfiles. Parameterized SQL in the adapters, canonical and verifiable migrations.

## Use cases

The adapter validates the transport; the application orchestrates authorization, transaction and ports; the domain checks its invariants. A disabled UI control grants no security. The tenant comes from the server context. External effects are explicit, with timeouts, bounds and retry or idempotence where needed. No silent catch and no save reported as successful before commit.

Business errors are distinguished from technical outages and mapped to the transport at the boundary. Logs are masked, with no client payload or secret. Exports, streams and background jobs use the same rights policies as HTTP.

## Useful tests

Test invariants, refusals, conflicts and failures; contract tests on the adapters. An interface without an implementation does not call for a dummy test. A change that moves a behaviour comes with a scenario and evidence. Measure restore and performance before promising their guarantees. No mocks that replace every security check with success. A fix comes with a test that fails without it; a right is tested accepted and refused, across organizations ([tests and CI](../rules/tests-and-ci.md), [access](../rules/access.md)).

## Definition of done

A change is finished when each point holds, or the pull request says why it does not apply:

1. The need is met and was checked in the running application, not only by compiling.
2. Tests cover the behaviour and fail without the change; rights are tested accepted and refused.
3. The checks of [CONTRIBUTING.md](../../CONTRIBUTING.md#checks) that cover it were run.
4. Errors are handled, input is bounded, and no secret or personal data reaches a log or a file.
5. Changed data has its migration, its restore and its upgrade from the previous release (`scripts/test-upgrade.py`, run by the release).
6. Interface text exists in the four languages, and the screenshots of changed screens are refreshed.
7. Boundaries, ADRs, contracts, documentation and `CHANGELOG.md` say what the code now does.
8. What was not checked is written in the pull request.

These rules are a policy. Only the checks run by the Git hooks, `make check` and the CI are automated.

SQLx 0.9: the Core repositories build the syntax through `Statement` (static fragments and parameter indexes), then pass the values exclusively through `Param`. Table and column names come from closed sets; composed filters stay typed. Identity limits its dynamic composition to the validated private table name. Do not add a global `AssertSqlSafe` marker to accept a string coming from a request.
