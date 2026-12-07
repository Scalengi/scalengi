//! Sessions and leases are scoped to a tenant/document/tab, never just a user.
use crate::{context::EditorContext, infrastructure::collaboration::Temporary};
use crate::{
    domain::modeling,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json, text},
    modules::{
        authorization::public::{Actor, uuid},
        catalog::public as catalog,
        documents::public as documents,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;
const COLORS: [&str; 6] = [
    "#2563eb", "#9333ea", "#ea580c", "#059669", "#db2777", "#0891b2",
];
async fn own(tx: &mut Tx, a: &Actor, doc: Uuid, session: Uuid) -> Result<Value> {
    db::rows(
        tx,
        "SELECT sequence,interaction_sequence,presence \
         FROM modeling_sessions \
         WHERE org_id=$1 AND document_id=$2 AND id=$3 AND user_id=$4 \
         AND expires_at>clock_timestamp()",
        &[id(a.org), id(doc), id(session), id(a.user)],
    )
    .await?
    .into_iter()
    .next()
    .ok_or(Error::new(410, "COLLABORATION_SESSION_EXPIRED"))
}
async fn serialize_room(tx: &mut Tx, a: &Actor, doc: Uuid) -> Result<()> {
    db::rows(
        tx,
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
        &[text(format!("collaboration:{}:{doc}", a.org))],
    )
    .await?;
    Ok(())
}
async fn purge(tx: &mut Tx, a: &Actor, doc: Uuid) -> Result<()> {
    db::execute(
        tx,
        "DELETE FROM modeling_sessions \
         WHERE org_id=$1 AND document_id=$2 AND expires_at<=clock_timestamp()",
        &[id(a.org), id(doc)],
    )
    .await?;
    db::execute(
        tx,
        "DELETE FROM modeling_locks \
         WHERE org_id=$1 AND document_id=$2 AND expires_at<=clock_timestamp()",
        &[id(a.org), id(doc)],
    )
    .await?;
    Ok(())
}
pub(crate) async fn join(tx: &mut Tx, a: &Actor, doc: Uuid, name: &str) -> Result<Value> {
    serialize_room(tx, a, doc).await?;
    let (_, editable) = catalog::process_access(tx, a, doc, false).await?;
    purge(tx, a, doc).await?;
    let count = db::one(
        tx,
        "SELECT count(*)::int AS total,count(*) FILTER(WHERE user_id=$3)::int AS mine \
         FROM modeling_sessions \
         WHERE org_id=$1 AND document_id=$2",
        &[id(a.org), id(doc), id(a.user)],
    )
    .await?;
    if count["total"].as_i64().unwrap_or(100) >= 100 || count["mine"].as_i64().unwrap_or(8) >= 8 {
        return Err(Error::new(429, "COLLABORATION_CAPACITY"));
    }
    let session = Uuid::new_v4();
    let raw = a.user.as_bytes();
    let index = u32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize % COLORS.len();
    db::execute(
        tx,
        "INSERT INTO modeling_sessions(org_id,document_id,id,user_id,name,color,\
         expires_at) \
         VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '10 seconds')",
        &[
            id(a.org),
            id(doc),
            id(session),
            id(a.user),
            text(name.chars().take(120).collect::<String>()),
            text(COLORS[index]),
        ],
    )
    .await?;
    Ok(json!({"sessionId":session,"editable":editable}))
}
pub(crate) async fn leave(tx: &mut Tx, a: &Actor, doc: Uuid, session: Uuid) -> Result<Value> {
    db::execute(
        tx,
        "DELETE FROM modeling_sessions \
         WHERE org_id=$1 AND document_id=$2 AND id=$3 AND user_id=$4",
        &[id(a.org), id(doc), id(session), id(a.user)],
    )
    .await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn state(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    session: Uuid,
    blocked: Vec<String>,
    temporary: &Temporary,
) -> Result<Value> {
    let (_, editable) = catalog::process_access(tx, a, doc, false).await?;
    own(tx, a, doc, session).await?;
    // A reader of the published version follows nobody's work in progress.
    let copy = documents::reads_copy(tx, a, doc).await?;
    let mut peers = db::rows(
        tx,
        "SELECT id AS \"sessionId\",name,color,sequence,\
         interaction_sequence AS \"interactionSequence\",\
         COALESCE(interaction_at>clock_timestamp()-interval '2 seconds',\
         false) AS \"interactionActive\" \
         FROM modeling_sessions \
         WHERE org_id=$1 AND document_id=$2 AND expires_at>clock_timestamp() \
         ORDER BY id",
        &[id(a.org), id(doc)],
    )
    .await?;
    temporary.overlay(a.org, doc, &mut peers).await?;
    if copy {
        peers.retain(|p| p["sessionId"] == session.to_string());
    }
    let mut locks = db::rows(
        tx,
        "SELECT l.element_id AS \"elementId\",l.session_id AS \"ownerSessionId\",\
         s.name AS \"ownerName\",s.color,\
         CASE WHEN l.session_id=$3 THEN l.token ELSE NULL END AS token \
         FROM modeling_locks l \
         JOIN modeling_sessions s ON (s.org_id,s.document_id,s.id)=(l.org_id,\
         l.document_id,l.session_id) \
         WHERE l.org_id=$1 AND l.document_id=$2 AND l.expires_at>clock_timestamp() \
         AND s.expires_at>clock_timestamp() \
         ORDER BY l.element_id",
        &[id(a.org), id(doc), id(session)],
    )
    .await?;
    if copy {
        locks.clear();
    }
    for l in &mut locks {
        if l["token"].is_null() {
            l.as_object_mut()
                .ok_or_else(Error::internal)?
                .remove("token");
        }
    }
    Ok(
        json!({"sessionId":session,"editable":editable,"participants":peers,"locks":locks,"blocked":blocked}),
    )
}
async fn reserve(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    session: Uuid,
    document: &Value,
    requested: &[String],
) -> Result<Vec<String>> {
    let scope = modeling::scope(document, requested)?;
    db::execute(
        tx,
        "DELETE FROM modeling_locks \
         WHERE org_id=$1 AND document_id=$2 AND session_id=$3 \
         AND NOT(element_id=ANY($4::text[]))",
        &[id(a.org), id(doc), id(session), Param::Texts(scope.clone())],
    )
    .await?;
    let conflict = db::rows(
        tx,
        "SELECT element_id \
         FROM modeling_locks \
         WHERE org_id=$1 AND document_id=$2 AND element_id=ANY($3::text[]) \
         AND session_id<>$4 AND expires_at>clock_timestamp() \
         ORDER BY element_id \
         LIMIT 1000",
        &[id(a.org), id(doc), Param::Texts(scope.clone()), id(session)],
    )
    .await?;
    if !conflict.is_empty() {
        return conflict
            .iter()
            .map(|r| Ok(string(r, "element_id")?.to_owned()))
            .collect();
    }
    if !scope.is_empty() {
        let rows = scope
            .iter()
            .map(|s| json!({"id":s,"token":Uuid::new_v4()}))
            .collect::<Vec<_>>();
        db::execute(
            tx,
            "INSERT INTO modeling_locks(org_id,document_id,element_id,session_id,token,\
             expires_at) \
             SELECT $1,$2,r.id,$3,r.token,clock_timestamp()+interval '10 seconds' \
             FROM jsonb_to_recordset($4::jsonb) AS r(id text,token uuid) \
             ON CONFLICT(org_id,document_id,element_id) \
             DO UPDATE SET expires_at=excluded.expires_at",
            &[id(a.org), id(doc), id(session), json(&json!(rows))],
        )
        .await?;
    }
    Ok(vec![])
}
pub(crate) async fn update(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    session: Uuid,
    input: &Value,
    p: &Protocol,
    temporary: &Temporary,
) -> Result<Value> {
    serialize_room(tx, a, doc).await?;
    let (_, editable) = catalog::process_access(tx, a, doc, false).await?;
    let previous = own(tx, a, doc, session).await?;
    let sequence = input["sequence"].as_i64().ok_or_else(Error::invalid)?;
    if sequence <= previous["sequence"].as_i64().unwrap_or(0) {
        return state(tx, a, doc, session, vec![], temporary).await;
    }
    purge(tx, a, doc).await?;
    // An empty selection/heartbeat/cursor needs neither a document reload nor graph validation.
    let has_graph_input = input["presence"]["selectedElementIds"]
        .as_array()
        .is_none_or(|v| !v.is_empty())
        || input
            .get("lockIds")
            .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
        || input.get("interaction").is_some();
    let snapshot = if has_graph_input {
        documents::reader_snapshot(tx, a, doc, p).await?
    } else {
        json!({"document":{"nodes":[],"edges":[]}})
    };
    let document = &snapshot["document"];
    let present: HashSet<_> = document["nodes"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .chain(document["edges"].as_array().ok_or_else(Error::invalid)?)
        .filter_map(|e| e["id"].as_str())
        .collect();
    let selected = input["presence"]["selectedElementIds"]
        .as_array()
        .ok_or_else(Error::invalid)?;
    if selected
        .iter()
        .any(|i| !i.as_str().is_some_and(|s| present.contains(s)))
    {
        return Err(Error::invalid());
    }
    let requested = input
        .get("lockIds")
        .unwrap_or(&input["presence"]["selectedElementIds"])
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(|s| s.as_str().map(str::to_owned).ok_or_else(Error::invalid))
        .collect::<Result<Vec<_>>>()?;
    let mut interaction = input.get("interaction").cloned();
    if let Some(i) = interaction.as_ref() {
        if !editable {
            return Err(Error::new(403, "MODELING_READ_ONLY"));
        }
        if i["sequence"].as_i64().unwrap_or(0)
            <= previous["interaction_sequence"].as_i64().unwrap_or(0)
        {
            interaction = None;
        } else {
            if i["documentId"] != doc.to_string() {
                return Err(Error::invalid());
            }
            let nodes = i["nodes"].as_array().ok_or_else(Error::invalid)?;
            let mut seen = HashSet::new();
            for n in nodes {
                let s = string(n, "id")?;
                if !seen.insert(s)
                    || !document["nodes"]
                        .as_array()
                        .ok_or_else(Error::invalid)?
                        .iter()
                        .any(|n| n["id"] == s)
                {
                    return Err(Error::invalid());
                }
            }
        }
    }
    let blocked = if editable {
        reserve(tx, a, doc, session, document, &requested).await?
    } else {
        db::execute(
            tx,
            "DELETE FROM modeling_locks WHERE org_id=$1 AND document_id=$2 AND session_id=$3",
            &[id(a.org), id(doc), id(session)],
        )
        .await?;
        vec![]
    };
    if let Some(i) = interaction.as_ref() {
        let requested = i["nodes"]
            .as_array()
            .ok_or_else(Error::invalid)?
            .iter()
            .map(|n| Ok(string(n, "id")?.to_owned()))
            .collect::<Result<Vec<_>>>()?;
        let needed = modeling::scope(document, &requested)?;
        let owned = db::rows(
            tx,
            "SELECT element_id \
             FROM modeling_locks \
             WHERE org_id=$1 AND document_id=$2 AND session_id=$3 \
             AND expires_at>clock_timestamp()",
            &[id(a.org), id(doc), id(session)],
        )
        .await?;
        let have: HashSet<_> = owned
            .iter()
            .filter_map(|v| v["element_id"].as_str())
            .collect();
        if needed.iter().any(|s| !have.contains(s.as_str())) {
            return Err(Error::new(409, "MODELING_LOCKED"));
        }
    }
    let i = interaction.unwrap_or(Value::Null);
    let seq = i["sequence"].as_i64().unwrap_or(0);
    db::execute(
        tx,
        "UPDATE modeling_sessions \
         SET sequence=$4,presence=$5,expires_at=clock_timestamp()+interval '10 seconds',\
         interaction_sequence=CASE WHEN $6::jsonb IS NULL THEN interaction_sequence ELSE \
         $7 END,interaction=NULL,\
         interaction_at=CASE WHEN $6::jsonb IS NULL THEN interaction_at ELSE \
         clock_timestamp() END \
         WHERE org_id=$1 AND document_id=$2 AND id=$3",
        &[
            id(a.org),
            id(doc),
            id(session),
            Param::Int(sequence),
            json(&json!({})),
            if i.is_null() {
                Param::NullJson
            } else {
                json(&json!(true))
            },
            Param::Int(seq),
        ],
    )
    .await?;
    temporary
        .store(
            EditorContext {
                organization: a.org,
                document: doc,
                editor: session,
            },
            sequence,
            &input["presence"],
            &i,
        )
        .await?;
    state(tx, a, doc, session, blocked, temporary).await
}
pub(crate) async fn frame(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    session: Uuid,
    after: u64,
    temporary: &Temporary,
) -> Result<Value> {
    let mut result = state(tx, a, doc, session, vec![], temporary).await?;
    if documents::reads_copy(tx, a, doc).await? {
        // The frozen copy has no commits to follow.
        result["commits"] = json!([]);
        result["revision"] = json!(after);
        return Ok(result);
    }
    let journal = documents::live_commits(tx, a, doc, after).await?;
    result["commits"] = journal["commits"].clone();
    result["revision"] = journal["revision"].clone();
    Ok(result)
}
pub(crate) async fn commit(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    input: &Value,
    p: &Protocol,
) -> Result<Value> {
    let command = &input["transaction"];
    modeling::transaction(command)?;
    if command["documentId"] != doc.to_string() {
        return Err(Error::new(400, "INVALID_MODELING_TRANSACTION"));
    }
    serialize_room(tx, a, doc).await?;
    // Room precedes process UPDATE; no shared lock promotion between concurrent commits.
    if !catalog::process_access(tx, a, doc, true).await?.1 {
        return Err(Error::new(403, "MODELING_READ_ONLY"));
    }
    let current = documents::snapshot(tx, a, doc, true, p).await?;
    if let Some(r) = documents::receipt(tx, a, doc, command).await? {
        return Ok(r);
    }
    let session = uuid(&input["sessionId"])?;
    own(tx, a, doc, session).await?;
    let required = modeling::scope(&current["document"], &modeling::transaction_ids(command)?)?;
    let held = db::rows(
        tx,
        "SELECT element_id,token,session_id \
         FROM modeling_locks \
         WHERE org_id=$1 AND document_id=$2 AND element_id=ANY($3::text[]) \
         AND expires_at>clock_timestamp()",
        &[id(a.org), id(doc), Param::Texts(required.clone())],
    )
    .await?;
    let held: HashMap<_, _> = held
        .iter()
        .map(|r| (r["element_id"].as_str().unwrap_or(""), r))
        .collect();
    let supplied: HashMap<_, _> = input["locks"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(|r| (r["elementId"].as_str().unwrap_or(""), &r["token"]))
        .collect();
    if required.iter().any(|s| {
        held.get(s.as_str()).is_none_or(|l| {
            l["session_id"] != session.to_string()
                || supplied
                    .get(s.as_str())
                    .is_none_or(|token| l["token"] != **token)
        })
    }) {
        return Err(Error::new(409, "MODELING_LEASE_LOST"));
    }
    let receipt = documents::persist(tx, a, doc, &current, command, p).await?;
    let removed = command["mutations"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .filter(|m| m["type"] == "remove")
        .filter_map(|m| m["element"]["id"].as_str())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if !removed.is_empty() {
        db::execute(
            tx,
            "DELETE FROM modeling_locks \
             WHERE org_id=$1 AND document_id=$2 AND element_id=ANY($3::text[])",
            &[id(a.org), id(doc), Param::Texts(removed)],
        )
        .await?;
    }
    Ok(receipt)
}

/// Restoration is a room-wide operation: preserve any other tab's fenced editing lease.
pub(crate) async fn prepare_restore(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    session: Uuid,
) -> Result<()> {
    serialize_room(tx, a, doc).await?;
    catalog::process_access(tx, a, doc, true).await?;
    own(tx, a, doc, session).await?;
    purge(tx, a, doc).await?;
    let other = db::rows(
        tx,
        "SELECT element_id \
         FROM modeling_locks \
         WHERE org_id=$1 AND document_id=$2 AND session_id<>$3 \
         AND expires_at>clock_timestamp() \
         LIMIT 1",
        &[id(a.org), id(doc), id(session)],
    )
    .await?;
    if !other.is_empty() {
        return Err(Error::new(409, "RESTORE_EDITOR_BUSY"));
    }
    db::execute(
        tx,
        "DELETE FROM modeling_locks WHERE org_id=$1 AND document_id=$2 AND session_id=$3",
        &[id(a.org), id(doc), id(session)],
    )
    .await?;
    Ok(())
}
