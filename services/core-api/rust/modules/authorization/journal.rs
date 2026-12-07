//! Reading the audit trail: who did what, from where, newest first, for
//! administrators, and how long the organization keeps it. Events are written by `audit`
//! in the transaction of the change they describe; the runtime role may neither update
//! nor delete them, it can only ask the database to apply the retention.
use super::public::Actor;
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, PgPool, id, text},
};
use serde_json::{Value, json};

const DEFAULT_LIMIT: u64 = 50;
const MAX_LIMIT: u64 = 100;
/// Actor and resource are named as the event recorded them; an event that recorded no
/// name falls back to their current names. Search covers actor and resource.
const PAGE: &str = "SELECT e.id::text AS id,e.action,e.actor_id AS \"actorId\",\
                    coalesce(e.actor_name,a.name) AS \"actorName\",\
                    coalesce(e.actor_email,a.email) AS \"actorEmail\",\
                    e.resource_id AS \"resourceId\",\
                    coalesce(e.resource_name,audit_resource_name(e.org_id,\
                    e.resource_id)) AS \"resourceName\",\
                    to_char(e.created_at AT TIME ZONE 'UTC',\
                    'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"createdAt\",\
                    e.request_id AS \"requestId\",e.client_address AS \"clientAddress\",\
                    e.user_agent AS \"userAgent\",e.method,e.route,\
                    coalesce(e.details,'{}'::jsonb) AS details \
                    FROM audit_events e \
                    LEFT JOIN accounts a ON a.id=e.actor_id \
                    WHERE e.org_id=$1 AND ($2::text='' \
                    OR strpos(lower(coalesce(e.actor_name,a.name,'')||' '||coalesce(e.actor_email,\
                    a.email,'')||' '||coalesce(e.resource_name,'')),lower($2))>0) \
                    AND ($3::text IS NULL OR split_part(e.action,'.',1)=$3) AND ($4::text IS NULL \
                    OR e.id<$4::bigint) \
                    ORDER BY e.id DESC \
                    LIMIT $5";

/// Filters of one page, read from the query string; an unknown key is refused.
#[derive(Debug, PartialEq, Eq)]
struct Query {
    search: String,
    family: Option<String>,
    before: Option<String>,
    limit: u64,
}

fn family(value: &str) -> bool {
    let mut bytes = value.bytes();
    value.len() <= 40
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn query(q: &Value) -> Result<Query> {
    let object = q.as_object().ok_or_else(Error::invalid)?;
    if object
        .keys()
        .any(|key| !["search", "family", "before", "limit"].contains(&key.as_str()))
    {
        return Err(Error::invalid());
    }
    let string = |key: &str| match object.get(key) {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.trim().to_owned())),
        Some(_) => Err(Error::invalid()),
    };
    let search = string("search")?.unwrap_or_default();
    if search.chars().count() > 120 {
        return Err(Error::invalid());
    }
    let family_filter = string("family")?.filter(|value| !value.is_empty());
    if family_filter.as_deref().is_some_and(|value| !family(value)) {
        return Err(Error::invalid());
    }
    // A cursor is the identifier of the last event of the previous page.
    let before = string("before")?;
    if before.as_deref().is_some_and(|value| {
        value.is_empty()
            || value.len() > 18
            || value.starts_with('0')
            || !value.bytes().all(|b| b.is_ascii_digit())
    }) {
        return Err(Error::invalid());
    }
    let limit = match object.get("limit") {
        None => DEFAULT_LIMIT,
        Some(value) => value
            .as_u64()
            .filter(|n| (1..=MAX_LIMIT).contains(n))
            .ok_or_else(Error::invalid)?,
    };
    Ok(Query {
        search,
        family: family_filter,
        before,
        limit,
    })
}

/// Reads the audit trail (ADR 0039).
const READ: &str = "audit.read";

/// One page of the organization's audit trail, for `audit.read`: the trail names
/// every member and every resource, whatever the reader's own rights on them, so the
/// permission is granted on purpose only (system administrators hold it implicitly).
pub(crate) async fn audit_page(tx: &mut db::Tx, a: &Actor, q: &Value) -> Result<Value> {
    a.require(READ)?;
    let q = query(q)?;
    let mut events = db::rows(
        tx,
        PAGE,
        &[
            id(a.org),
            text(q.search),
            Param::Text(q.family),
            Param::Text(q.before),
            Param::Int(q.limit as i64 + 1),
        ],
    )
    .await?;
    let more = events.len() as u64 > q.limit;
    events.truncate(q.limit as usize);
    let next = if more {
        events.last().map(|event| event["id"].clone())
    } else {
        None
    };
    Ok(json!({ "events": events, "nextCursor": next }))
}

/// Most events one export holds; beyond, the answer says it was cut and filters narrow it.
const EXPORT_LIMIT: usize = 10_000;

/// The events matching the filters of the list, newest first, for a file kept outside the
/// application. The export is itself an event: the file names members and carries client
/// addresses, so who took it, and how much, stays in the trail.
pub(crate) async fn export_audit(tx: &mut db::Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require(READ)?;
    let q = query(input)?;
    if q.before.is_some() || input.get("limit").is_some() {
        return Err(Error::invalid());
    }
    let mut events = db::rows(
        tx,
        PAGE,
        &[
            id(a.org),
            text(q.search.as_str()),
            Param::Text(q.family.clone()),
            Param::Text(None),
            Param::Int(EXPORT_LIMIT as i64 + 1),
        ],
    )
    .await?;
    let truncated = events.len() > EXPORT_LIMIT;
    events.truncate(EXPORT_LIMIT);
    let mut details = serde_json::Map::new();
    details.insert("count".into(), json!(events.len()));
    if !q.search.is_empty() {
        details.insert("search".into(), json!(q.search));
    }
    if let Some(family) = q.family {
        details.insert("family".into(), json!(family));
    }
    if truncated {
        details.insert("truncated".into(), json!(true));
    }
    super::public::audit_detail(tx, a, "audit.exported", a.org, None, Value::Object(details))
        .await?;
    Ok(json!({ "events": events, "truncated": truncated }))
}

/// Longest retention that can be chosen, in days; 0 keeps events forever.
const MAX_RETENTION_DAYS: i64 = 3650;

/// How many days the organization keeps its audit events; 0 means forever.
pub(crate) async fn audit_retention(tx: &mut db::Tx, a: &Actor) -> Result<Value> {
    a.require(READ)?;
    db::one(
        tx,
        "SELECT audit_retention_days AS days FROM organizations WHERE id=$1",
        &[id(a.org)],
    )
    .await
}
/// Changes the retention and applies it at once: events older than the new duration are
/// removed for good. The change itself is an event, with the previous duration. Erasing
/// part of the trail stays with system administrators: `audit.read` only reads.
pub(crate) async fn save_audit_retention(
    tx: &mut db::Tx,
    a: &Actor,
    input: &Value,
) -> Result<Value> {
    a.admin()?;
    let days = input["days"]
        .as_i64()
        .filter(|days| (0..=MAX_RETENTION_DAYS).contains(days))
        .ok_or_else(Error::invalid)?;
    let old = audit_retention(tx, a).await?;
    db::execute(
        tx,
        "UPDATE organizations SET audit_retention_days=$2 WHERE id=$1",
        &[id(a.org), Param::Int(days)],
    )
    .await?;
    super::public::audit_detail(
        tx,
        a,
        "audit.retention.updated",
        a.org,
        None,
        json!({"before":old["days"],"after":days}),
    )
    .await?;
    db::one(tx, "SELECT purge_audit_events() AS removed", &[]).await?;
    audit_retention(tx, a).await
}
/// Applies the retention of every organization; returns how many events were removed.
pub(crate) async fn purge_audit_events(pool: &PgPool) -> Result<i64> {
    let mut tx = db::begin(pool, uuid::Uuid::nil(), None).await?;
    let removed = db::one(&mut tx, "SELECT purge_audit_events() AS removed", &[]).await?;
    tx.commit().await?;
    Ok(removed["removed"].as_i64().unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::{Query, query};
    use serde_json::json;

    #[test]
    fn a_query_defaults_to_the_first_page() {
        assert_eq!(
            query(&json!({})).ok(),
            Some(Query {
                search: String::new(),
                family: None,
                before: None,
                limit: 50
            })
        );
        assert_eq!(
            query(&json!({"search":" Ada ","family":"inventory","before":"1200","limit":100})).ok(),
            Some(Query {
                search: "Ada".into(),
                family: Some("inventory".into()),
                before: Some("1200".into()),
                limit: 100
            })
        );
        // An empty family means every family.
        assert_eq!(
            query(&json!({"family":""})).ok().and_then(|q| q.family),
            None
        );
    }

    #[test]
    fn a_malformed_filter_is_refused() {
        for bad in [
            json!({"family":"Inventory"}),
            json!({"family":"a.b"}),
            json!({"family":"1x"}),
            json!({"before":"0"}),
            json!({"before":"-1"}),
            json!({"before":"12a"}),
            json!({"before":"1234567890123456789"}),
            json!({"limit":0}),
            json!({"limit":101}),
            json!({"limit":"10"}),
            json!({"search":"x".repeat(121)}),
            json!({"actor":"x"}),
            json!([]),
        ] {
            assert!(query(&bad).is_err(), "{bad}");
        }
    }
}
