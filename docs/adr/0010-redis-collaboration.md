# ADR 0010 — Redis collaboration per diagram, PostgreSQL authority

**Superseded by [ADR 0042](0042-single-core-process.md)** for 1.0.0: Redis was removed; one Core process keeps the temporary state in memory. The PostgreSQL authority described here is unchanged.

10 October 2026 — integration requested by the owner after the Rust consolidation and PostgreSQL identity.

## Scope and threats

An authenticated user joins a Modeling diagram in an organization they may access. Each tab has its own session UUID, including for the same account. Readers can send presence, editors a preview under a lock. A foreign user, a reader who writes, a forged session owner and an old lock generation must be refused. Cursors, selection and preview are private data: no payload, cookie, connection URL or secret in the logs.

The former Socket.IO Core configured no shared relay for cursors; the historical engine indexed some presences per user and used KEYS. These mechanisms are not carried over. No new microservice: the Rust Core owns the existing SSE protocol and a concrete Redis adapter.

## Decision

PostgreSQL remains the authority for rights, editor sessions, sequences, deadlines, locks with generation tokens, structured documents, revisions and receipts. Redis holds only the temporary presence and preview payloads, under keys `namespace:{organization:document}:session:editor`, with a 10-second TTL. Names and colours come from the SQL accounts and sessions. Previews expire after 2 seconds through their SQL deadline; neither geometry nor presence is saved as a document.

A read uses MGET on the UUIDs coming only from live, authorized SQL participants, at most 100. No global KEYS or SCAN. Lock tokens and rights are never stored in Redis. An atomic script refuses a replacement by an older sequence and keeps the previous preview when the heartbeat does not carry one.

The temporary write comes before the SQL commit, with a bounded delay and a contract check before commit. Reads expose a Redis payload only when its sequence exactly matches the validated SQL sequence. A rolled-back SQL write can therefore leave a temporary key, but it is invisible and expires; a new attempt with the same sequence can replace it. There is no distributed PostgreSQL/Redis transaction. Losing an old cursor in that case is acceptable; losing a business commit never is.

Each instance shares one Pub/Sub subscription per active room. Notifications carry only "changed", are sent after commit and are coalesced at 80 ms. SSE readers revalidate identity and rights at least every second, reread the durable journal and reconcile the temporary state. A missed notification is therefore recovered without depending on a Redis history. Unchanged frames are not sent again. Bounded queues, an SSE write timeout and the existing caps are kept.

Updates and joins take a shared organization lock that protects revocation, then a transactional room lock. Purging is limited to the document. Heartbeats and cursors with neither selection nor preview no longer reload the graph. Document edits keep the atomic session, lock and token check at the SQL commit.

## Failure, operations and limits

**Addendum of 11 November 2026:** [ADR 0031, section 10](0031-distributed-extensions-and-bsl-license.md#10-optional-redis) adds an in-memory adapter for a single instance. The Redis requirement below describes the initial decision; Redis remains required for temporary states shared between several API instances. The PostgreSQL, sequence, rights and commit rules are unchanged. A failure of a configured Redis does not switch collaboration to memory mode.

Redis is required for a full multi-instance workspace configuration. A failure refuses temporary updates with 503 and an SQL rollback; it closes the stream with a controlled error. A PostgreSQL commit that already succeeded stays successful if its Redis notification fails. Reconnection rereads the PostgreSQL journal, clients renew their presence, and lost keys grant no right. SQL sessions are never renewed by a request with an outdated sequence.

Local Redis is separate for development and tests: non-root, read-only, no persistence, bounded memory and clients, `noeviction` policy and an ACL limited to the namespace and the commands used. Production requires a `rediss` URL with user and password and an explicit namespace; TLS, ACL, private network and monitoring are operator requirements. No Redis secret is sent to the browser.

A PostgreSQL restore invalidates all editor sessions before traffic resumes. Old Redis keys cannot recreate their SQL UUIDs; letting them expire is enough, or the namespace can be changed. Do not restore Redis as a source of documents.

Criteria: multi-user parity across two instances, isolation by organization, document and tab, sequences and fencing, expiry, rights revoked during a stream, failure and recovery with receipts and no double commit, restore and local measurement. The caps are not a production capacity; fan-out and SQL authorization reads stay proportional to the number of users. The identity's RSA audit remains a separate decision, with no exception enabled.

Primary references: [redis-rs 1.7.1](https://docs.rs/redis/1.7.1/redis/), [Pub/Sub and at-most-once delivery](https://redis.io/docs/latest/develop/use-cases/pub-sub/).

A Lua read atomically checks the sum of sizes before MGET: temporary payloads are limited to 1 MB per frame and room, SQL participants to 100 at most, and each JSON value to 500 KB. This bound protects transfer and decoding on the API side; it can refuse a room state that is too large until the previews expire or are renewed. Full SSE frames stay capped at 2 MB.

Keeping the transport alive at rest: SSE comments every 2 seconds, recognized by the host adapter's watchdog (6 seconds). Dropping unchanged frames causes no artificial reconnection; a missing heartbeat always closes the connection and triggers a catch-up. Frontend recipe with 12 seconds of comments at rest, then interruption and reconnection, and an HTTP recipe of the real heartbeat. No change to Modeling's rendering or internal components.
