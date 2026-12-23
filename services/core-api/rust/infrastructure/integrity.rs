//! `scalengi-core-api verify-audit`: checks the chain of the audit log (ADR 0053) with the
//! operator role. The fingerprints are computed by the query below, never by the functions
//! stored in the database: whoever changed an event could have changed those too.
use sqlx_core::{connection::Connection, query::query, query_scalar::query_scalar, row::Row};
use sqlx_postgres::PgConnection;
use uuid::Uuid;

type Outcome<T> = std::result::Result<T, String>;

/// The head of a chain copied outside the instance: `<organization>:<seal>:<hash>`.
#[derive(Debug, PartialEq, Eq)]
struct Anchor {
    organization: Uuid,
    seal: i64,
    hash: String,
}

const USAGE: &str =
    "usage: scalengi-core-api verify-audit [--anchor <organization>:<seal>:<hash>]...";

fn anchors(arguments: &[String]) -> Outcome<Vec<Anchor>> {
    let mut rest = arguments.iter();
    let mut anchors = Vec::new();
    while let Some(argument) = rest.next() {
        if argument != "--anchor" {
            return Err(USAGE.to_owned());
        }
        let anchor = rest.next().and_then(|value| {
            let (organization, value) = value.split_once(':')?;
            let (seal, hash) = value.split_once(':')?;
            Some(Anchor {
                organization: organization.parse().ok()?,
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

fn database(_: sqlx_core::error::Error) -> String {
    // Driver messages can carry connection details.
    "The audit log could not be read".to_owned()
}

/// The first broken seal of one organization, compared with the seal before it.
const FIRST_BROKEN: &str = "WITH linked AS (\
     SELECT s.*, lag(s.seq, 1, c.start_seq) OVER w AS before_seq, \
     lag(s.hash, 1, c.start_hash) OVER w AS before_hash \
     FROM audit_seals s JOIN audit_chains c USING (org_id) \
     WHERE s.org_id = $1 WINDOW w AS (ORDER BY s.seq)), \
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
     FROM linked l LEFT JOIN audit_events e ON e.id = l.event_id AND e.org_id = $1) \
     SELECT seq, event_id, problem FROM checked WHERE problem IS NOT NULL \
     ORDER BY seq LIMIT 1";

/// The chain of one organization: what is broken, or what it holds.
async fn chain(
    connection: &mut PgConnection,
    organization: Uuid,
    anchors: &[Anchor],
) -> Outcome<std::result::Result<String, String>> {
    if let Some(row) = query(FIRST_BROKEN)
        .bind(organization)
        .fetch_optional(&mut *connection)
        .await
        .map_err(database)?
    {
        let event: i64 = row.try_get("event_id").map_err(database)?;
        let seal: i64 = row.try_get("seq").map_err(database)?;
        let problem: String = row.try_get("problem").map_err(database)?;
        return Ok(Err(format!("event {event} (seal {seal}): {problem}")));
    }
    let row = query(
        "SELECT c.seq, encode(c.hash, 'hex') AS hash, c.start_seq, \
         (SELECT count(*) FROM audit_events e WHERE e.org_id = $1 AND NOT e.sealed) AS waiting, \
         (SELECT min(e.id) FROM audit_events e WHERE e.org_id = $1 AND e.sealed \
         AND NOT EXISTS (SELECT 1 FROM audit_seals s WHERE s.event_id = e.id)) AS unknown, \
         (SELECT count(*) FROM audit_seals s WHERE s.org_id = $1 AND NOT s.purged) AS events, \
         coalesce((SELECT s.seq = c.seq AND s.hash = c.hash FROM audit_seals s \
         WHERE s.org_id = $1 ORDER BY s.seq DESC LIMIT 1), \
         c.seq IS NULL OR (c.seq = c.start_seq AND c.hash = c.start_hash)) AS complete \
         FROM (SELECT 1) one LEFT JOIN audit_chains c ON c.org_id = $1",
    )
    .bind(organization)
    .fetch_one(&mut *connection)
    .await
    .map_err(database)?;
    if let Some(event) = row.try_get::<Option<i64>, _>("unknown").map_err(database)? {
        return Ok(Err(format!(
            "event {event}: marked as sealed, but its seal does not exist"
        )));
    }
    if !row.try_get::<bool, _>("complete").map_err(database)? {
        return Ok(Err(
            "the last events and their seals were removed, or the end of the chain was changed"
                .to_owned(),
        ));
    }
    let waiting: i64 = row.try_get("waiting").map_err(database)?;
    let Some(seal) = row.try_get::<Option<i64>, _>("seq").map_err(database)? else {
        return Ok(Ok(format!("not sealed yet, {waiting} events waiting")));
    };
    let start: i64 = row.try_get("start_seq").map_err(database)?;
    for anchor in anchors {
        if anchor.seal < start {
            return Ok(Err(format!(
                "seal {} is older than the events kept (they start after seal {start}): use a more recent copy",
                anchor.seal
            )));
        }
        let found: Option<String> = query_scalar(
            "SELECT encode(hash, 'hex') FROM audit_seals WHERE org_id = $1 AND seq = $2 \
             UNION ALL SELECT encode(start_hash, 'hex') FROM audit_chains \
             WHERE org_id = $1 AND start_seq = $2",
        )
        .bind(organization)
        .bind(anchor.seal)
        .fetch_optional(&mut *connection)
        .await
        .map_err(database)?;
        if found.as_ref() != Some(&anchor.hash) {
            return Ok(Err(format!(
                "seal {} does not match the copy: the chain was rebuilt after it was taken",
                anchor.seal
            )));
        }
    }
    let events: i64 = row.try_get("events").map_err(database)?;
    let hash: String = row.try_get("hash").map_err(database)?;
    Ok(Ok(format!(
        "{events} events checked after seal {start}, {waiting} waiting; head {organization}:{seal}:{hash}"
    )))
}

/// Prints one line per organization; an error when any chain is broken.
pub async fn run(arguments: &[String]) -> Outcome<()> {
    let anchors = anchors(arguments)?;
    let url = super::migrations::operator_url()?;
    let mut connection = PgConnection::connect(&url).await.map_err(database)?;
    let mut tx = connection.begin().await.map_err(database)?;
    // One consistent picture while the application keeps writing.
    query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(database)?;
    // Row policies would hide every organization from a restricted role.
    let allowed: bool =
        query_scalar("SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user")
            .fetch_one(&mut *tx)
            .await
            .map_err(database)?;
    if !allowed {
        return Err("The check needs the migration role".to_owned());
    }
    let mut organizations: Vec<Uuid> = query_scalar(
        "SELECT org_id FROM audit_chains UNION SELECT org_id FROM audit_events ORDER BY 1",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(database)?;
    // A copied head must find its organization, even when nothing is left of it.
    for anchor in &anchors {
        if !organizations.contains(&anchor.organization) {
            organizations.push(anchor.organization);
        }
    }
    let mut broken = 0;
    for organization in organizations {
        let (mine, exists): (Vec<Anchor>, bool) = (
            anchors
                .iter()
                .filter(|anchor| anchor.organization == organization)
                .map(|anchor| Anchor {
                    organization,
                    seal: anchor.seal,
                    hash: anchor.hash.clone(),
                })
                .collect(),
            query_scalar("SELECT EXISTS(SELECT 1 FROM audit_chains WHERE org_id = $1)")
                .bind(organization)
                .fetch_one(&mut *tx)
                .await
                .map_err(database)?,
        );
        let checked = if !exists && !mine.is_empty() {
            Err("no chain is left for this copy".to_owned())
        } else {
            chain(&mut tx, organization, &mine).await?
        };
        match checked {
            Ok(summary) => println!("OK      {organization}  {summary}"),
            Err(problem) => {
                broken += 1;
                println!("BROKEN  {organization}  {problem}");
            }
        }
    }
    if broken > 0 {
        return Err(format!("Audit log altered: {broken} broken chains"));
    }
    println!("Audit log verified");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::anchors;

    #[test]
    fn a_copied_head_is_read_strictly() {
        let read = |value: &str| anchors(&["--anchor".to_owned(), value.to_owned()]);
        let id = "5f0f4a52-6a0e-4c0e-9d0e-2f3f7d1f6a01";
        let hash = "ab".repeat(32);
        assert!(anchors(&[]).is_ok_and(|anchors| anchors.is_empty()));
        assert!(read(&format!("{id}:12:{hash}")).is_ok_and(|a| a.len() == 1 && a[0].seal == 12));
        for bad in [
            String::new(),
            format!("{id}:12"),
            format!("{id}:0:{hash}"),
            format!("{id}:12:{}", "z".repeat(64)),
            format!("x:12:{hash}"),
        ] {
            assert!(read(&bad).is_err(), "{bad}");
        }
        assert!(anchors(&["--force".to_owned()]).is_err());
    }
}
