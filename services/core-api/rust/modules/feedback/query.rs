use crate::{
    error::{Error, Result},
    infrastructure::database::{Param, id, optional_id, text},
    modules::{
        authorization::public::{Actor, uuid},
        documents::public as documents,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};

// Materialize the current user's authorized context once per statement; otherwise
// view inlining can repeat the process policy for every feedback in a join.
pub(super) const AUTHORIZED: &str = "authorized AS MATERIALIZED (SELECT * FROM scalengi_process_feedback_context \
                                     WHERE org_id=$1)";
// Counts without text search do not need message bodies. The lateral root lookup
// stays correlated when required, even before PostgreSQL refreshes statistics.
pub(super) fn join(with_root: bool) -> &'static str {
    if with_root {
        "JOIN authorized c ON c.org_id=f.org_id AND c.process_id=f.process_id \
         JOIN LATERAL (SELECT author_name,content FROM feedback_messages \
         WHERE org_id=f.org_id AND id=f.id OFFSET 0) root ON true"
    } else {
        "JOIN authorized c ON c.org_id=f.org_id \
         AND c.process_id=f.process_id CROSS JOIN (SELECT ''::text AS content) root"
    }
}
// The name is the one the caller reads (published for a reader), and a
// search never matches a text of the work in progress the caller does not read.
pub(super) const COLUMNS: &str = "f.id,f.process_id AS \"processId\",\
                                  scalengi_reader_text(f.org_id,f.process_id,$2,'name',\
                                  c.process_name) AS \"processName\",c.catalog_id AS \"catalogId\",\
                                  c.catalog_name AS \"catalogName\",f.element_id AS \"elementId\",\
                                  f.element_label AS \"elementLabel\",f.status,f.highlighted,f.archived,f.version,\
                                  f.created_at AS \"createdAt\",root.author_name AS \"authorName\",root.content,\
                                  (SELECT count(*) FROM feedback_messages m \
                                  WHERE m.org_id=f.org_id AND m.thread_id=f.id \
                                  AND m.parent_id IS NOT NULL) AS \"replyCount\",\
                                  (SELECT count(*) FROM feedback_votes v \
                                  WHERE v.org_id=f.org_id AND v.message_id=f.id AND v.vote=1) AS upvotes,\
                                  (SELECT count(*) FROM feedback_votes v \
                                  WHERE v.org_id=f.org_id AND v.message_id=f.id AND v.vote=-1) AS downvotes,\
                                  (SELECT CASE v.vote WHEN 1 THEN 'up' ELSE 'down' END FROM feedback_votes v \
                                  WHERE v.org_id=f.org_id AND v.message_id=f.id AND v.user_id=$2) AS \"userVote\"";
pub(super) const FILTER: &str = "f.org_id=$1 AND ($3::uuid IS NULL OR f.process_id=$3) AND ($4::uuid IS NULL OR c.catalog_id=$4) AND ($5::text IS NULL OR f.element_id=$5) AND (NOT $6::boolean OR f.element_id IS NULL) AND ($7='all' OR f.status=$7) AND (NOT $8::boolean OR f.highlighted) AND ($9::boolean OR NOT f.archived) AND ($10='' OR strpos(lower(root.content||' '||(CASE WHEN scalengi_reads_draft(f.org_id,f.process_id,$2) THEN coalesce(f.element_label,'') ELSE '' END)||' '||scalengi_reader_text(f.org_id,f.process_id,$2,'name',c.process_name)),lower($10))>0)";
pub(super) fn parameters(a: &Actor, q: &Value) -> Result<Vec<Param>> {
    if q["globalOnly"] == "true" && q.get("elementId").is_some() {
        return Err(Error::invalid());
    }
    Ok(vec![
        id(a.org),
        id(a.user),
        optional_id(&q["processId"])?,
        optional_id(&q["catalogId"])?,
        Param::Text(q["elementId"].as_str().map(str::to_owned)),
        Param::Bool(q["globalOnly"] == "true"),
        text(q["status"].as_str().unwrap_or("all")),
        Param::Bool(q["featured"] == "true"),
        Param::Bool(q["archived"] == "true"),
        text(q["search"].as_str().unwrap_or("")),
    ])
}
pub(super) fn limit(q: &Value) -> Result<usize> {
    let n = match &q["limit"] {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.parse().ok(),
        Value::Null => Some(20),
        _ => None,
    }
    .ok_or_else(Error::invalid)?;
    if !(1..=100).contains(&n) {
        return Err(Error::invalid());
    }
    Ok(n as usize)
}
pub(super) fn scope(q: &Value) -> Result<String> {
    let mut q = q.clone();
    if let Some(q) = q.as_object_mut() {
        q.remove("cursor");
        q.remove("limit");
    }
    documents::fingerprint(&q)
}
pub(super) fn cursor(
    q: &Value,
    p: &Protocol,
    scope: &str,
) -> Result<(Option<String>, Option<uuid::Uuid>)> {
    let Some(raw) = q["cursor"].as_str() else {
        return Ok((None, None));
    };
    let v = p.input(
        "feedbackCursorInput",
        serde_json::from_str(raw).map_err(|_| Error::invalid())?,
    )?;
    if v["scope"] != scope {
        return Err(Error::invalid());
    }
    Ok((Some(string(&v, "at")?.to_owned()), Some(uuid(&v["id"])?)))
}
pub(super) fn next(row: &Value, scope: &str) -> Result<String> {
    Ok(serde_json::to_string(
        &json!({"at":row["createdAt"],"id":row["id"],"scope":scope}),
    )?)
}
