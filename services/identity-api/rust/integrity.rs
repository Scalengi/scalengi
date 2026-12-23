//! `scalengi-identity-api verify-journal`: checks the chain of the security log (ADR 0053)
//! with the operator role. The fingerprints are computed by the query below, never by the
//! functions stored in the database: whoever changed an event could have changed those too.
use crate::postgres::{self, PgConnection, PgPoolOptions, Row, query, query_scalar};

/// The head of the chain copied outside the instance: `<seal>:<hash>`.
#[derive(Debug, PartialEq, Eq)]
struct Anchor {
    seal: i64,
    hash: String,
}

const USAGE: &str = "usage: scalengi-identity-api verify-journal [--anchor <seal>:<hash>]...";

fn anchors(arguments: &[String]) -> Result<Vec<Anchor>, String> {
    let mut rest = arguments.iter();
    let mut anchors = Vec::new();
    while let Some(argument) = rest.next() {
        if argument != "--anchor" {
            return Err(USAGE.to_owned());
        }
        let anchor = rest.next().and_then(|value| {
            let (seal, hash) = value.split_once(':')?;
            Some(Anchor {
                seal: seal.parse().ok().filter(|seal| *seal > 0)?,
                hash: Some(hash.to_ascii_lowercase()).filter(|hash| {
                    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
                })?,
            })
        });
        anchors.push(anchor.ok_or(USAGE)?);
    }
    Ok(anchors)
}

fn unreadable(_: postgres::Error) -> String {
    // Driver messages can carry connection details.
    "The security log could not be read".to_owned()
}

/// The first broken seal, compared with the seal before it.
const FIRST_BROKEN: &str = "WITH linked AS (\
     SELECT s.*, lag(s.seq, 1, c.start_seq) OVER w AS before_seq, \
     lag(s.hash, 1, c.start_hash) OVER w AS before_hash \
     FROM security_seals s CROSS JOIN security_chain c WINDOW w AS (ORDER BY s.seq)), \
     checked AS (SELECT l.seq, l.event_id, CASE \
     WHEN l.seq <> l.before_seq + 1 THEN 'one or more seals before it were removed' \
     WHEN e.id IS NULL AND NOT l.purged THEN 'the event was removed' \
     WHEN e.id IS NOT NULL AND l.purged THEN 'the event is marked as removed but is present' \
     WHEN e.id IS NOT NULL AND l.event_hash <> sha256(convert_to((\
     jsonb_strip_nulls(to_jsonb(e) - 'sealed' - 'details') \
     || jsonb_build_object('created_at', \
     (extract(epoch FROM e.created_at) * 1000000)::bigint, \
     'details', e.details::text))::text, 'UTF8')) THEN 'the event was changed' \
     WHEN l.hash <> sha256(l.before_hash || l.event_hash) THEN 'its seal was changed' \
     END AS problem \
     FROM linked l LEFT JOIN security_events e ON e.id = l.event_id) \
     SELECT seq, event_id, problem FROM checked WHERE problem IS NOT NULL \
     ORDER BY seq LIMIT 1";

/// What the chain holds, or what is wrong with it.
async fn check(connection: &mut PgConnection, anchors: &[Anchor]) -> Result<String, String> {
    if let Some(row) = query(FIRST_BROKEN)
        .fetch_optional(&mut *connection)
        .await
        .map_err(unreadable)?
    {
        let event: i64 = row.try_get("event_id").map_err(unreadable)?;
        let seal: i64 = row.try_get("seq").map_err(unreadable)?;
        let problem: String = row.try_get("problem").map_err(unreadable)?;
        return Err(format!(
            "Security log altered: event {event} (seal {seal}): {problem}"
        ));
    }
    let Some(row) = query(
        "SELECT c.seq, encode(c.hash, 'hex') AS hash, c.start_seq, \
         (SELECT count(*) FROM security_events WHERE NOT sealed) AS waiting, \
         (SELECT min(e.id) FROM security_events e WHERE e.sealed \
         AND NOT EXISTS (SELECT 1 FROM security_seals s WHERE s.event_id = e.id)) AS unknown, \
         (SELECT count(*) FROM security_seals WHERE NOT purged) AS events, \
         coalesce((SELECT s.seq = c.seq AND s.hash = c.hash FROM security_seals s \
         ORDER BY s.seq DESC LIMIT 1), \
         c.seq = c.start_seq AND c.hash = c.start_hash) AS complete \
         FROM security_chain c",
    )
    .fetch_optional(&mut *connection)
    .await
    .map_err(unreadable)?
    else {
        return Err("Security log altered: its chain was removed".to_owned());
    };
    if let Some(event) = row
        .try_get::<Option<i64>, _>("unknown")
        .map_err(unreadable)?
    {
        return Err(format!(
            "Security log altered: event {event}: marked as sealed, but its seal does not exist"
        ));
    }
    if !row.try_get::<bool, _>("complete").map_err(unreadable)? {
        return Err("Security log altered: the last events and their seals were removed, or the end of the chain was changed".to_owned());
    }
    let start: i64 = row.try_get("start_seq").map_err(unreadable)?;
    for anchor in anchors {
        if anchor.seal < start {
            return Err(format!(
                "Seal {} is older than the events kept (they start after seal {start}): use a more recent copy",
                anchor.seal
            ));
        }
        let found: Option<String> = query_scalar(
            "SELECT encode(hash, 'hex') FROM security_seals WHERE seq = $1 \
             UNION ALL SELECT encode(start_hash, 'hex') FROM security_chain \
             WHERE start_seq = $1",
        )
        .bind(anchor.seal)
        .fetch_optional(&mut *connection)
        .await
        .map_err(unreadable)?;
        if found.as_ref() != Some(&anchor.hash) {
            return Err(format!(
                "Security log altered: seal {} does not match the copy: the chain was rebuilt after it was taken",
                anchor.seal
            ));
        }
    }
    let (seal, events, waiting): (i64, i64, i64) = (
        row.try_get("seq").map_err(unreadable)?,
        row.try_get("events").map_err(unreadable)?,
        row.try_get("waiting").map_err(unreadable)?,
    );
    let hash: String = row.try_get("hash").map_err(unreadable)?;
    let head = if seal > 0 {
        format!("; head {seal}:{hash}")
    } else {
        String::new()
    };
    Ok(format!(
        "Security log verified: {events} events checked after seal {start}, {waiting} waiting{head}"
    ))
}

pub async fn run(arguments: &[String]) -> Result<String, String> {
    let anchors = anchors(arguments)?;
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&crate::migrate::url()?)
        .await
        .map_err(|_| "identity database unreachable with the migration role".to_owned())?;
    let mut tx = pool.begin().await.map_err(unreadable)?;
    // One consistent picture while the service keeps writing.
    query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(unreadable)?;
    check(&mut tx, &anchors).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db,
        journal::{Event, purge, seal},
        postgres::{PgPool, raw_sql},
    };

    #[test]
    fn a_copied_head_is_read_strictly() {
        let read = |value: &str| anchors(&["--anchor".to_owned(), value.to_owned()]);
        let hash = "ab".repeat(32);
        assert!(anchors(&[]).unwrap().is_empty());
        assert_eq!(read(&format!("12:{hash}")).unwrap()[0].seal, 12);
        for bad in ["", "12", "0:ab", "12:zz", &format!("-1:{hash}")] {
            assert!(read(bad).is_err(), "{bad}");
        }
        assert!(anchors(&["--force".to_owned()]).is_err());
    }

    async fn verify(pool: &PgPool, anchors: &[Anchor]) -> Result<String, String> {
        check(&mut pool.acquire().await.unwrap(), anchors).await
    }
    async fn alter(pool: &PgPool, sql: &'static str) {
        raw_sql(sql).execute(pool).await.unwrap();
    }
    /// A chain of five events and what the first check says of it.
    async fn chain() -> (PgPool, String) {
        let pool = db::test_connect(&db::test_database().await).await.unwrap();
        for _ in 0..5 {
            Event::new("signin.succeeded")
                .detail("method", "password")
                .record(&pool)
                .await;
        }
        assert_eq!(seal(&pool).await.unwrap(), 5);
        assert_eq!(seal(&pool).await.unwrap(), 0);
        let summary = verify(&pool, &[]).await.unwrap();
        assert!(summary.contains("5 events checked"), "{summary}");
        (pool, summary)
    }
    fn head(summary: &str) -> Anchor {
        let head = summary.rsplit("head ").next().unwrap().to_owned();
        anchors(&["--anchor".to_owned(), head])
            .unwrap()
            .pop()
            .unwrap()
    }

    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn a_changed_removed_or_forged_event_is_named() {
        for (change, expected) in [
            (
                "UPDATE security_events SET outcome = 'failure' WHERE id = 3",
                "event 3 (seal 3): the event was changed",
            ),
            (
                "UPDATE security_events SET details = '{}' WHERE id = 2",
                "event 2 (seal 2): the event was changed",
            ),
            (
                "UPDATE security_events SET created_at = created_at + interval '1 microsecond' WHERE id = 5",
                "event 5 (seal 5): the event was changed",
            ),
            (
                "DELETE FROM security_events WHERE id = 1",
                "event 1 (seal 1): the event was removed",
            ),
            (
                "DELETE FROM security_events WHERE id = 3; DELETE FROM security_seals WHERE seq = 3",
                "event 4 (seal 4): one or more seals before it",
            ),
            (
                "DELETE FROM security_events WHERE id = 5; DELETE FROM security_seals WHERE seq = 5",
                "the last events",
            ),
            (
                // The fingerprint is rewritten too: the seal no longer follows.
                "UPDATE security_events SET outcome = 'failure' WHERE id = 3; \
                 UPDATE security_seals s SET event_hash = security_event_fingerprint(e) \
                 FROM security_events e WHERE e.id = 3 AND s.event_id = 3",
                "event 3 (seal 3): its seal was changed",
            ),
            (
                "INSERT INTO security_events(action, outcome, sealed) VALUES ('signin.forged', 'success', TRUE)",
                "event 6: marked as sealed",
            ),
        ] {
            let (pool, _) = chain().await;
            alter(&pool, change).await;
            // Sealing and the retention run again and do not cover it up.
            seal(&pool).await.unwrap();
            purge(&pool).await.unwrap();
            let problem = verify(&pool, &[]).await.unwrap_err();
            assert!(problem.contains(expected), "{change}: {problem}");
        }
    }

    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn a_rebuilt_chain_is_caught_by_a_copied_head_only() {
        let (pool, summary) = chain().await;
        let copy = head(&summary);
        assert!(verify(&pool, &[head(&summary)]).await.is_ok());
        alter(
            &pool,
            "UPDATE security_events SET outcome = 'failure', sealed = FALSE WHERE id = 3; \
             UPDATE security_events SET sealed = FALSE; DELETE FROM security_seals; \
             UPDATE security_chain SET seq = 0, hash = ''",
        )
        .await;
        seal(&pool).await.unwrap();
        assert!(verify(&pool, &[]).await.is_ok());
        assert!(
            verify(&pool, &[copy])
                .await
                .unwrap_err()
                .contains("rebuilt")
        );
    }

    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn the_retention_leaves_a_chain_that_can_be_checked() {
        let (pool, summary) = chain().await;
        // Two old events in the middle of the chain, written after recent ones.
        alter(
            &pool,
            "INSERT INTO security_events(action, outcome, created_at) VALUES \
             ('signin.old', 'success', now() - interval '500 days'), \
             ('signin.old', 'success', now() - interval '400 days'), \
             ('signin.recent', 'success', now())",
        )
        .await;
        assert_eq!(purge(&pool).await.unwrap(), 2);
        let middle = verify(&pool, &[head(&summary)]).await.unwrap();
        assert!(middle.contains("6 events checked after seal 0"), "{middle}");
        // Everything before them expires: the chain starts after the last removed event.
        let (fresh, _) = chain().await;
        alter(
            &fresh,
            "DELETE FROM security_seals; UPDATE security_chain SET seq = 0, hash = ''; \
             UPDATE security_events SET sealed = FALSE; \
             UPDATE security_events SET created_at = now() - interval '400 days' WHERE id <= 3",
        )
        .await;
        assert_eq!(purge(&fresh).await.unwrap(), 3);
        let kept = verify(&fresh, &[]).await.unwrap();
        assert!(kept.contains("2 events checked after seal 3"), "{kept}");
        let old = Anchor {
            seal: 2,
            hash: "ab".repeat(32),
        };
        assert!(
            verify(&fresh, &[old])
                .await
                .unwrap_err()
                .contains("more recent")
        );
        // Nothing left at all is still a valid chain, and it goes on.
        alter(
            &fresh,
            "UPDATE security_events SET sealed = FALSE, created_at = now() - interval '400 days'; \
             DELETE FROM security_seals; UPDATE security_chain SET seq = 0, hash = '', \
             start_seq = 0, start_hash = ''",
        )
        .await;
        assert_eq!(purge(&fresh).await.unwrap(), 2);
        assert!(verify(&fresh, &[]).await.unwrap().contains("0 events"));
        Event::new("signin.succeeded").record(&fresh).await;
        seal(&fresh).await.unwrap();
        assert!(
            verify(&fresh, &[])
                .await
                .unwrap()
                .contains("1 events checked after seal 2")
        );
    }
}
