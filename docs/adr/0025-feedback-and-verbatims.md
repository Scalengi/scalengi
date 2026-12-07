# ADR 0025 — Feedback and the Verbatims business source

16 October 2026. Accepted for the integration requested by the owner.

The Rust Core owns a Feedback module: threads, messages, votes, handling and PostgreSQL receipts. A thread targets a process or an occurrence, and messages keep their immutable parent. Process rights are re-evaluated on every read and command, RLS is forced, and the commit comes before success. Authorized readers can comment, reply and vote; editors classify; managers archive and highlight. Localized writes take the shared organization lock, then the process lock before the thread's, without promoting SHARE to UPDATE.

Catalog exposes a public SQL view of the process context, filtered by the public policy `scalengi_can_read_process`; Feedback does not read Catalog's private tables. Documents resolves the existence and context of an occurrence through its facade. The host composes badges through Modeling's public decorations; no message or counter in the graph. PostgreSQL remains the authority; grouped revalidation, with no polling per element.

Views remains a controlled renderer with no network access or storage. A versioned Feedback source feeds Verbatims; unit weight, an explicit "not provided" sentiment, and a citation ID identical to the message. Inventory v1 reports are kept. `saved_reports` distinguishes sources, keeps the Inventory foreign key where it applies and saves only the intent. The corpus is bounded and refused explicitly beyond the limit, with no silent truncation.

Reference: analysis and parity scenarios. Implementation and evidence: increment 34. Improvement projects and the real Supabase migration remain separate; no historical link may be dropped by a future import.
