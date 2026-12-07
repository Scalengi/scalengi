use super::query::{self, AUTHORIZED, COLUMNS, FILTER};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::{
        authorization::public::{Actor, uuid},
        catalog::public as catalog,
        documents::public as documents,
    },
    protocol::Protocol,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

/// For someone who reads a published copy, a thread shows the element as
/// that copy names it; a thread on an element the copy does not hold shows no element.
async fn veil(tx: &mut Tx, a: &Actor, rows: &mut [Value]) -> Result<()> {
    let mut known: HashMap<Uuid, documents::Shown> = HashMap::new();
    for row in rows {
        let Some(element) = row["elementId"].as_str().map(str::to_owned) else {
            continue;
        };
        let process = uuid(&row["processId"])?;
        if let std::collections::hash_map::Entry::Vacant(entry) = known.entry(process) {
            entry.insert(documents::shown(tx, a, process).await?);
        }
        match known.get(&process) {
            Some(documents::Shown::Current) | None => {}
            Some(shown) => match shown.label(&element) {
                Some(label) => row["elementLabel"] = label,
                None => {
                    row["elementId"] = Value::Null;
                    row["elementLabel"] = Value::Null;
                }
            },
        }
    }
    Ok(())
}
pub(super) async fn thread(tx: &mut Tx, a: &Actor, key: Uuid, lock: bool) -> Result<Value> {
    let r = db::one(
        tx,
        "SELECT process_id AS \"processId\" \
         FROM feedback_threads \
         WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    catalog::process_access(tx, a, uuid(&r["processId"])?, false).await?;
    if lock {
        db::one(
            tx,
            "SELECT id FROM feedback_threads WHERE org_id=$1 AND id=$2 FOR UPDATE",
            &[id(a.org), id(key)],
        )
        .await?;
    }
    let row = db::one(
        tx,
        db::Statement::new("")
            .push("WITH ")
            .push(AUTHORIZED)
            .push(" SELECT ")
            .push(COLUMNS)
            .push(" FROM feedback_threads f ")
            .push(query::join(true))
            .push(" WHERE f.org_id=$1 AND f.id=$3"),
        &[id(a.org), id(a.user), id(key)],
    )
    .await?;
    let mut rows = [row];
    veil(tx, a, &mut rows).await?;
    let [row] = rows;
    Ok(row)
}
pub(crate) async fn page(tx: &mut Tx, a: &Actor, q: &Value, p: &Protocol) -> Result<Value> {
    let q = p.input("feedbackFilterInput", q.clone())?;
    if let Some(process) = q["processId"].as_str() {
        catalog::process_access(
            tx,
            a,
            Uuid::parse_str(process).map_err(|_| Error::invalid())?,
            false,
        )
        .await?;
    }
    let limit = query::limit(&q)?;
    let scope = query::scope(&q)?;
    let (at, key) = query::cursor(&q, p, &scope)?;
    let mut params = query::parameters(a, &q)?;
    let count_join = query::join(!q["search"].as_str().unwrap_or("").is_empty());
    let page_join = query::join(true);
    let total = db::one(
        tx,
        db::Statement::new("")
            .push("WITH ")
            .push(AUTHORIZED)
            .push(" SELECT count(*) AS total FROM feedback_threads f ")
            .push(count_join)
            .push(" WHERE ")
            .push(FILTER)
            .push(" AND $2::uuid IS NOT NULL"),
        &params,
    )
    .await?;
    params.extend([
        Param::Text(at),
        Param::Id(key),
        Param::Int(limit as i64 + 1),
    ]);
    // Enrich only the authorized page, not every matching thread before sorting.
    let mut items = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push("WITH ")
            .push(AUTHORIZED)
            .push(", selected AS MATERIALIZED (SELECT f.* FROM feedback_threads f ")
            .push(count_join)
            .push(" WHERE ")
            .push(FILTER)
            .push(
                " AND ($11::timestamptz IS NULL \
                 OR (f.created_at,f.id)<($11::timestamptz,$12::uuid)) \
                 ORDER BY f.created_at DESC,f.id DESC \
                 LIMIT $13) SELECT ",
            )
            .push(COLUMNS)
            .push(" FROM selected f ")
            .push(page_join)
            .push(" ORDER BY f.created_at DESC,f.id DESC"),
        &params,
    )
    .await?;
    let more = items.len() > limit;
    items.truncate(limit);
    veil(tx, a, &mut items).await?;
    let next = if more {
        items.last().map(|r| query::next(r, &scope)).transpose()?
    } else {
        None
    };
    Ok(json!({"items":items,"total":total["total"],"nextCursor":next}))
}
pub(crate) async fn detail(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    q: &Value,
    p: &Protocol,
) -> Result<Value> {
    let source = db::one(
        tx,
        "SELECT thread_id FROM feedback_messages WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    let key = uuid(&source["thread_id"])?;
    let t = thread(tx, a, key, false).await?;
    let process = uuid(&t["processId"])?;
    let (_, editable) = catalog::process_access(tx, a, process, false).await?;
    let manage = catalog::feedback_permissions(tx, a, process).await?;
    let q = p.input("feedbackMessagesInput", q.clone())?;
    let scope = documents::fingerprint(&json!({"thread":key,"user":a.user,"org":a.org}))?;
    let (at, last) = query::cursor(&q, p, &scope)?;
    let limit = 50;
    let mut messages = db::rows(
        tx,
        "SELECT m.id,m.thread_id AS \"threadId\",m.parent_id AS \"parentId\",\
         m.author_id AS \"authorId\",m.author_name AS \"authorName\",m.content,\
         m.created_at AS \"createdAt\",\
         (m.author_id=$3 AND NOT EXISTS(SELECT 1 FROM feedback_messages c \
         WHERE c.org_id=m.org_id AND c.thread_id=m.thread_id \
         AND c.parent_id=m.id)) AS \"canDelete\" \
         FROM feedback_messages m \
         WHERE m.org_id=$1 AND m.thread_id=$2 AND ($4::timestamptz IS NULL \
         OR (m.created_at,m.id)>($4::timestamptz,$5::uuid)) \
         ORDER BY m.created_at,m.id \
         LIMIT 51",
        &[
            id(a.org),
            id(key),
            id(a.user),
            Param::Text(at),
            Param::Id(last),
        ],
    )
    .await?;
    for m in &mut messages {
        if m["canDelete"].is_null() {
            m["canDelete"] = json!(false);
        }
    }
    let more = messages.len() > limit;
    messages.truncate(limit);
    let next = if more {
        messages
            .last()
            .map(|r| query::next(r, &scope))
            .transpose()?
    } else {
        None
    };
    let available = if let Some(element) = t["elementId"].as_str() {
        documents::existing_node_ids(tx, a, process, vec![element.to_owned()])
            .await?
            .contains(element)
    } else {
        true
    };
    Ok(
        json!({"thread":t,"messages":messages,"nextCursor":next,"canClassify":editable,"canModerate":manage,"targetAvailable":available}),
    )
}
pub(crate) async fn summary(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    catalog::process_access(tx, a, process, false).await?;
    let counts = db::rows(
        tx,
        "SELECT element_id AS \"elementId\",count(*) AS count \
         FROM feedback_threads \
         WHERE org_id=$1 AND process_id=$2 \
         GROUP BY element_id \
         ORDER BY element_id \
         LIMIT 10002",
        &[id(a.org), id(process)],
    )
    .await?;
    if counts.len() > 10001 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    // Elements the caller does not read are not counted for them.
    let counts = match documents::shown(tx, a, process).await? {
        documents::Shown::Current => counts,
        shown => counts
            .into_iter()
            .filter(|row| {
                row["elementId"]
                    .as_str()
                    .is_none_or(|element| shown.label(element).is_some())
            })
            .collect(),
    };
    Ok(json!({"counts":counts}))
}
pub(crate) async fn report(tx: &mut Tx, a: &Actor, q: &Value, p: &Protocol) -> Result<Value> {
    let q = p.input("feedbackReportQueryInput", q.clone())?;
    if let Some(process) = q["processId"].as_str() {
        catalog::process_access(
            tx,
            a,
            Uuid::parse_str(process).map_err(|_| Error::invalid())?,
            false,
        )
        .await?;
    }
    let mut params = query::parameters(a, &q)?;
    params.extend([
        Param::Bool(q["includeReplies"] == true),
        Param::Text(q["from"].as_str().map(str::to_owned)),
        Param::Text(q["to"].as_str().map(str::to_owned)),
    ]);
    if let (Some(from), Some(to)) = (q["from"].as_str(), q["to"].as_str()) {
        let range = db::one(
            tx,
            "SELECT $1::timestamptz<=$2::timestamptz AS valid",
            &[text(from), text(to)],
        )
        .await?;
        if range["valid"] != true {
            return Err(Error::invalid());
        }
    }
    // Correlated, bounded message reads prevent a stale-statistics nested loop from
    // evaluating process RLS for every thread/message combination. No policy is bypassed.
    let report_join = "FROM feedback_threads f \
                       JOIN scalengi_process_feedback_context c ON c.org_id=f.org_id \
                       AND c.process_id=f.process_id \
                       JOIN LATERAL (SELECT content FROM feedback_messages \
                       WHERE org_id=f.org_id AND id=f.id OFFSET 0) root ON true \
                       JOIN LATERAL (SELECT id,content,created_at FROM feedback_messages \
                       WHERE org_id=f.org_id AND thread_id=f.id \
                       AND ($11::boolean OR parent_id IS NULL) \
                       AND ($12::timestamptz IS NULL OR created_at>=$12::timestamptz) \
                       AND ($13::timestamptz IS NULL OR created_at<=$13::timestamptz) LIMIT 501 \
                       OFFSET 0) m ON true";
    // Ordering is irrelevant when the corpus is rejected. Sort the complete accepted
    // corpus (at most 500 messages) after admission rather than sorting an unbounded join.
    let mut items = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push(
                "SELECT m.id,m.content AS text,m.created_at AS \"createdAt\",\
                 c.catalog_name AS category,''::text AS team,'unknown'::text AS sentiment,\
                 1 AS weight ",
            )
            .push(report_join)
            .push(" WHERE ")
            .push(FILTER)
            .push(" AND $2::uuid IS NOT NULL LIMIT 501"),
        &params,
    )
    .await?;
    if items.len() > 500
        || items
            .iter()
            .filter_map(|v| v["text"].as_str())
            .map(str::len)
            .sum::<usize>()
            > 1_000_000
    {
        return Err(Error::new(413, "FEEDBACK_SCOPE_TOO_LARGE"));
    }
    items.sort_by(|a, b| {
        b["createdAt"]
            .as_str()
            .cmp(&a["createdAt"].as_str())
            .then_with(|| b["id"].as_str().cmp(&a["id"].as_str()))
    });
    for item in &mut items {
        item.as_object_mut()
            .ok_or_else(Error::internal)?
            .remove("createdAt");
    }
    Ok(json!({"total":items.len(),"verbatims":items}))
}
