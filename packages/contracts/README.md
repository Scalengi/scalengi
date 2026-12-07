# @scalengi/contracts

Public v1 formats and runtime validation, with no storage or UI types.

Public contract: `src/public.ts`. Transport contracts live in `@scalengi/contracts`. No business module is installed here.

Tests: `tests/contracts.test.ts` (refusals and contracts) and `tests/baseline.test.ts` (initial core). Checks are registered in `config/components.json`. Allowed imports are in `config/import-boundaries.json`; check them at workspace level.

Startup and validation: [core guide](../../docs/foundations/running-core.md).
