# Analysis of the code and research — 7 October 2026

Historical record. A targeted static analysis of the local files of the previous application, before the rewrite; no application started and no change in the former repositories. Git references: frontend `017bc58a266d4cd835c8f207d003d33a9de273df`, backend `b0001c4dddbfa91eb7d63872d6acac6489600953`. Figures cover the TS/TSX/Rust files under their `src` folders, tests included; local files may differ from HEAD. Not an exhaustive audit and not a measurement of LLM tokens.

| Scope | Files | Lines | Files >500 lines |
| --- | ---: | ---: | ---: |
| Frontend src | 586 | 90,838 | 30 |
| Core API src | 124 | 41,900 | 28 |

## Verified findings

The frontend already organized many journeys as features with API, hooks, components and types: keep this principle. `features/inventories/api/inventories-service.ts` separates transport and normalization; it does, however, accept two response envelopes. The future contract had to choose one explicit envelope and a bounded compatibility adapter.

`services/core-api/src/api/index.ts` assembled the routes but also carried metrics and health/readiness. `src/index.ts` initialized clients, registries, connectors and servers through global services. `services/inventory.service.ts` imported the Supabase client and a process repository directly; business logic and storage were therefore not fully independent. This justified access ports and explicit composition, without creating one network service per domain.

The large search hot spots included `process.routes.ts` (1,957 lines), `users.routes.ts` (1,793), `auth.routes.ts` (1,313), `PlaygroundLayout.tsx` (1,406), `useSmartRealtime.ts` (1,289) and `ReplayGraphPanel.tsx` (1,271). They were candidates for splitting by use case during their migration; no arbitrary size limit forced an immediate split.

The backend manifests used `--if-present` for several recursive checks: a package without a script could silently be missing from validation. The new registry imposes explicit checks. Contracts and type definitions were scattered between frontend, services, storage and modules; dependency versions and React type versions were not all aligned in the frontend declarations.

## Foundation decisions

A short entry point, a map of domains, layer conventions and public contracts, decisions in ADRs. A search starts from the domain, then the targeted files, instead of loading the whole repository. No code cache or vector index is required: the map contains only controlled paths, roles and keywords.

No token reduction or product latency gain is claimed as measured. The volumes above provide a reference; measure files read, context bytes, searches and time on comparable tasks.

## Risks kept visible

Multi-organization security, identity, durability and collaboration described in architecture.md remained business prerequisites. Rearranging folders does not solve them.
