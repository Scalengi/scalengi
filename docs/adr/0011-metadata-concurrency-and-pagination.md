# ADR 0011 — Entry versions and bounded concurrency

Status: accepted for structural increment 12, 10 October 2026.

A process keeps a PostgreSQL metadata version initialized to 1; PUT requires this version and runs a conditional UPDATE with an atomic increment. Access is checked before a `409 PROCESS_VERSION_CONFLICT` can be revealed. A Modeling transaction does not change this version; the document title keeps its own contract. Creations keep their contract; former PUT requests without a version are explicitly refused (400) to remove silent overwrites.

The routes `GET /catalogs/search`, `/members/search` and `/roles/search` add literal search (120 characters), page 1–10000, limit 1–50 (24 by default), a total and name/id ordering. Authorizations come before COUNT and LIMIT in SQL. The former indexes stay compatible and bounded by the existing quotas, for selectors; no new service or authorization cache.

The shared organization lock protects localized writes against an exclusive revocation. Governance writes and operations that affect quotas stay exclusive. Commits take the room lock before the process's exclusive lock and the edit check, avoiding a concurrent SHARE→UPDATE promotion. Other diagrams can progress at the same time; an advisory hash collision only adds contention.

Consequences: less contention between documents, explicit conflicts between forms, quota and revocation guarantees kept. OFFSET stays bounded and suited to the current capacities (1,000 catalogs or members, 500 functions); cursor pagination and indexed search will be needed before a documented increase of these capacities. No commitment to unlimited scaling.

Recipe and limits: increment 12.
