use super::reads;
use crate::{
    context::Session,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, optional_id, text},
    modules::{
        authorization::public::{self as auth, Actor, uuid},
        catalog::public as catalog,
        documents::public as documents,
    },
    protocol::string,
};
use serde_json::{Value, json};
use uuid::Uuid;

async fn replay(tx: &mut Tx, a: &Actor, message: Uuid, hash: &str) -> Result<Option<Value>> {
    let rows = db::rows(
        tx,
        "SELECT actor_id,fingerprint,thread_id \
         FROM feedback_requests \
         WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(message)],
    )
    .await?;
    match rows.first() {
        None => Ok(None),
        Some(r) if r["actor_id"] == a.user.to_string() && r["fingerprint"] == hash => {
            // A retry answers what was already done and audited.
            auth::audit_unchanged(tx).await?;
            Ok(Some(json!({"id":r["thread_id"]})))
        }
        Some(_) => Err(Error::new(409, "FEEDBACK_REQUEST_REUSED")),
    }
}
async fn insert(
    tx: &mut Tx,
    a: &Actor,
    s: &Session,
    v: &Value,
    process: Uuid,
    thread: Uuid,
    hash: &str,
) -> Result<Value> {
    let message = uuid(&v["id"])?;
    let content = string(v, "content")?.trim();
    if content.is_empty() || content.chars().count() > 5000 {
        return Err(Error::invalid());
    }
    db::execute(
        tx,
        "INSERT INTO feedback_messages(org_id,id,thread_id,process_id,parent_id,\
         author_id,author_name,content,fingerprint) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        &[
            id(a.org),
            id(message),
            id(thread),
            id(process),
            optional_id(&v["parentId"])?,
            id(a.user),
            text(s.user.display_name.chars().take(500).collect::<String>()),
            text(content),
            text(hash),
        ],
    )
    .await?;
    db::execute(
        tx,
        "INSERT INTO feedback_requests(org_id,id,process_id,thread_id,actor_id,\
         fingerprint) \
         VALUES($1,$2,$3,$4,$5,$6)",
        &[
            id(a.org),
            id(message),
            id(process),
            id(thread),
            id(a.user),
            text(hash),
        ],
    )
    .await?;
    auth::audit(tx, a, "feedback.created", message).await?;
    Ok(json!({"id":thread}))
}
pub(crate) async fn create(tx: &mut Tx, a: &Actor, s: &Session, v: &Value) -> Result<Value> {
    let process = uuid(&v["processId"])?;
    let key = uuid(&v["id"])?;
    catalog::process_access(tx, a, process, false).await?;
    db::rows(
        tx,
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        &[text(format!("feedback:{}:{}", a.org, key))],
    )
    .await?;
    let hash = documents::fingerprint(v)?;
    if let Some(r) = replay(tx, a, key, &hash).await? {
        return Ok(r);
    }
    let target = documents::feedback_target(tx, a, process, v["elementId"].as_str()).await?;
    db::execute(
        tx,
        "INSERT INTO feedback_threads(org_id,id,process_id,element_id,element_label) \
         VALUES($1,$2,$3,$4,$5)",
        &[
            id(a.org),
            id(key),
            id(process),
            Param::Text(v["elementId"].as_str().map(str::to_owned)),
            Param::Text(target["label"].as_str().map(str::to_owned)),
        ],
    )
    .await?;
    insert(tx, a, s, v, process, key, &hash).await
}
pub(crate) async fn reply(
    tx: &mut Tx,
    a: &Actor,
    s: &Session,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    let t = reads::thread(tx, a, key, true).await?;
    let hash = documents::fingerprint(&json!({"thread":key,"input":v}))?;
    if let Some(r) = replay(tx, a, uuid(&v["id"])?, &hash).await? {
        return Ok(r);
    }
    db::one(
        tx,
        "SELECT id FROM feedback_messages WHERE org_id=$1 AND thread_id=$2 AND id=$3",
        &[id(a.org), id(key), id(uuid(&v["parentId"])?)],
    )
    .await?;
    insert(tx, a, s, v, uuid(&t["processId"])?, key, &hash).await
}
pub(crate) async fn vote(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    reads::thread(tx, a, key, true).await?;
    if v["vote"].is_null() {
        db::execute(
            tx,
            "DELETE FROM feedback_votes WHERE org_id=$1 AND message_id=$2 AND user_id=$3",
            &[id(a.org), id(key), id(a.user)],
        )
        .await?;
    } else {
        let value = if v["vote"] == "up" { 1 } else { -1 };
        db::execute(
            tx,
            "INSERT INTO feedback_votes(org_id,message_id,user_id,vote) \
             VALUES($1,$2,$3,$4) \
             ON CONFLICT(org_id,message_id,user_id) \
             DO UPDATE SET vote=excluded.vote",
            &[id(a.org), id(key), id(a.user), Param::Int(value)],
        )
        .await?;
    }
    Ok(json!({"ok":true}))
}
pub(crate) async fn treat(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    let t = reads::thread(tx, a, key, true).await?;
    let process = uuid(&t["processId"])?;
    let (_, edit) = catalog::process_access(tx, a, process, false).await?;
    if !edit {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    if (t["archived"] != v["archived"] || t["highlighted"] != v["highlighted"])
        && !catalog::feedback_permissions(tx, a, process).await?
    {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    if t["version"] != v["expectedVersion"] {
        return Err(Error::new(409, "FEEDBACK_VERSION_CONFLICT"));
    }
    db::execute(
        tx,
        "UPDATE feedback_threads \
         SET status=$3,highlighted=$4,archived=$5,version=version+1 \
         WHERE org_id=$1 AND id=$2",
        &[
            id(a.org),
            id(key),
            text(string(v, "status")?),
            Param::Bool(v["highlighted"] == true),
            Param::Bool(v["archived"] == true),
        ],
    )
    .await?;
    // Only the fields that really changed; an identical save is no change.
    let after = json!({"status":string(v, "status")?,"highlighted":v["highlighted"] == true,"archived":v["archived"] == true});
    let mut details = json!({});
    auth::audit_field_changes(
        &mut details,
        &["status", "highlighted", "archived"],
        &t,
        &after,
    );
    if details.as_object().is_some_and(|d| d.is_empty()) {
        auth::audit_unchanged(tx).await?;
    } else {
        auth::audit_detail(tx, a, "feedback.treated", key, None, details).await?;
    }
    Ok(json!({"ok":true}))
}
pub(crate) async fn delete_message(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    message: Uuid,
) -> Result<Value> {
    reads::thread(tx, a, key, true).await?;
    let m = db::one(
        tx,
        "SELECT author_id \
         FROM feedback_messages \
         WHERE org_id=$1 AND thread_id=$2 AND id=$3",
        &[id(a.org), id(key), id(message)],
    )
    .await?;
    if m["author_id"] != a.user.to_string() {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let child = db::rows(
        tx,
        "SELECT id \
         FROM feedback_messages \
         WHERE org_id=$1 AND thread_id=$2 AND parent_id=$3 \
         LIMIT 1",
        &[id(a.org), id(key), id(message)],
    )
    .await?;
    if !child.is_empty() {
        return Err(Error::new(409, "FEEDBACK_HAS_REPLIES"));
    }
    if key == message {
        db::execute(
            tx,
            "DELETE FROM feedback_threads WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(key)],
        )
        .await?;
    } else {
        db::execute(
            tx,
            "DELETE FROM feedback_messages WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(message)],
        )
        .await?;
    }
    auth::audit(tx, a, "feedback.deleted", message).await?;
    Ok(json!({"ok":true}))
}
