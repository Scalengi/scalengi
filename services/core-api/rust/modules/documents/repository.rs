//! Durable native occurrences, immutable receipts and public graph projections.
use crate::{
    domain::{modeling, semantics::Guidance},
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
        organization::public as organization,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;
pub(crate) async fn snapshot(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    write: bool,
    p: &Protocol,
) -> Result<Value> {
    let (name, editable) = catalog::process_access(tx, a, doc, write).await?;
    let row = db::rows(
        tx,
        "SELECT * FROM modeling_documents WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(doc)],
    )
    .await?
    .into_iter()
    .next();
    if row.as_ref().is_some_and(|r| {
        !p.accepts_document_package(&r["package_version"])
            || r["schema_version"] != 1
            || !p.accepts_libraries(&r["libraries"])
    }) {
        return Err(Error::new(409, "MODELING_VERSION_INCOMPATIBLE"));
    }
    let elements = db::rows(
        tx,
        "SELECT * \
         FROM modeling_elements \
         WHERE org_id=$1 AND document_id=$2 \
         ORDER BY kind,ordinal",
        &[id(a.org), id(doc)],
    )
    .await?;
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    for row in elements {
        let mut shared =
            json!({"id":row["id"],"label":row["label"],"properties":row["properties"]});
        if !row["style"].is_null() {
            shared["style"] = row["style"].clone();
        }
        if row["kind"] == "node" {
            shared["shapeId"] = row["type"].clone();
            shared["position"] = row["position"].clone();
            shared["size"] = row["size"].clone();
            if !row["parent_id"].is_null() {
                shared["parentId"] = row["parent_id"].clone();
            }
            if !row["attached_to_id"].is_null() {
                shared["attachedToId"] = row["attached_to_id"].clone();
            }
            if !row["label_offset"].is_null() {
                shared["labelOffset"] = row["label_offset"].clone();
            }
            nodes.push(shared);
        } else {
            shared["kind"] = row["type"].clone();
            shared["sourceNodeId"] = row["source_id"].clone();
            shared["targetNodeId"] = row["target_id"].clone();
            for (src, dst) in [
                ("source_port", "sourcePort"),
                ("target_port", "targetPort"),
                ("source_anchor", "sourceAnchor"),
                ("target_anchor", "targetAnchor"),
                ("waypoints", "waypoints"),
                ("label_position", "labelPosition"),
            ] {
                if !row[src].is_null() {
                    shared[dst] = row[src].clone();
                }
            }
            edges.push(shared);
        }
    }
    let document = json!({"schemaVersion":1,"id":doc,"title":row.as_ref().map(|r|r["title"].clone()).unwrap_or(json!(name)),"nodes":nodes,"edges":edges});
    modeling::validate(&document, p)?;
    let libraries = row
        .as_ref()
        .map(|r| r["libraries"].clone())
        .unwrap_or_else(|| p.metadata["libraries"].clone());
    if !p.declares_shapes(&libraries, &document) {
        return Err(Error::new(409, "MODELING_VERSION_INCOMPATIBLE"));
    }

    Ok(
        json!({"revision":row.as_ref().map(|r|r["revision"].clone()).unwrap_or(json!(0)),"document":document,"editable":editable,"packageVersion":row.as_ref().map(|r|r["package_version"].clone()).unwrap_or_else(||p.metadata["packageVersion"].clone()),"libraries":libraries}),
    )
}
/// The document route: the work in progress, or the frozen copy for a reader.
pub(crate) async fn reader_snapshot(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    p: &Protocol,
) -> Result<Value> {
    match super::reading::reading(tx, a, process).await? {
        super::reading::Reading::Current => snapshot(tx, a, process, false, p).await,
        super::reading::Reading::Copy(copy) => {
            if !p.accepts_document_package(&copy["snapshot"]["packageVersion"])
                || !p.declares_shapes(
                    &copy["snapshot"]["libraries"],
                    &copy["snapshot"]["document"],
                )
            {
                return Err(Error::new(409, "MODELING_VERSION_INCOMPATIBLE"));
            }
            Ok(super::reading::copy_snapshot(&copy))
        }
    }
}
pub(crate) async fn journal(tx: &mut Tx, a: &Actor, doc: Uuid, after: u64) -> Result<Value> {
    // The transaction history route is for writers; readers follow the live
    // stream, whose frames carry the commits after their revision (C2b moves readers to
    // the published version).
    super::reviews::history_access(tx, a, doc, None).await?;
    live_commits(tx, a, doc, after).await
}
/// Commits after a revision, for the live stream of someone the caller already checked.
pub(crate) async fn live_commits(tx: &mut Tx, a: &Actor, doc: Uuid, after: u64) -> Result<Value> {
    let head = db::rows(
        tx,
        "SELECT revision FROM modeling_documents WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(doc)],
    )
    .await?;
    let revision = head
        .first()
        .and_then(|v| v["revision"].as_u64())
        .unwrap_or(0);
    if after > revision {
        return Err(Error::new(409, "MODELING_CONFLICT"));
    }
    let commits = db::rows(
        tx,
        "SELECT revision,payload AS transaction \
         FROM modeling_commits \
         WHERE org_id=$1 AND document_id=$2 AND revision>$3 \
         ORDER BY revision \
         LIMIT 100",
        &[id(a.org), id(doc), Param::Int(after as i64)],
    )
    .await?;
    Ok(json!({"revision":revision,"commits":commits}))
}
pub(crate) async fn resume(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    ids: &Value,
    p: &Protocol,
) -> Result<Value> {
    let snapshot = reader_snapshot(tx, a, doc, p).await?;
    let receipts = db::rows(
        tx,
        "SELECT transaction_id \
         FROM modeling_commits \
         WHERE org_id=$1 AND document_id=$2 AND transaction_id=ANY($3::uuid[])",
        &[id(a.org), id(doc), auth::ids(ids)?],
    )
    .await?;
    let accepted: HashSet<_> = receipts
        .iter()
        .filter_map(|r| r["transaction_id"].as_str())
        .collect();
    let resolutions=ids.as_array().ok_or_else(Error::invalid)?.iter().map(|v|json!({"id":v,"status":if accepted.contains(v.as_str().unwrap_or("")){"accepted"}else{"unseen"}})).collect::<Vec<_>>();
    Ok(json!({"snapshot":snapshot,"resolutions":resolutions}))
}
// Called with the process row exclusively locked. Receipt lookup precedes lease checks:
// retrying an acknowledged command must survive session/lease expiry.
pub(crate) fn fingerprint(tx: &Value) -> Result<String> {
    Ok(crate::infrastructure::digest::sha256(
        serde_json_canonicalizer::to_vec(tx)?,
    ))
}
pub(crate) async fn receipt(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    command: &Value,
) -> Result<Option<Value>> {
    let hash = fingerprint(command)?;
    let command_id = auth::uuid(&command["id"])?;
    let row = db::rows(
        tx,
        "SELECT fingerprint,revision,payload AS transaction \
         FROM modeling_commits \
         WHERE org_id=$1 AND document_id=$2 AND transaction_id=$3",
        &[id(a.org), id(doc), id(command_id)],
    )
    .await?
    .into_iter()
    .next();
    if let Some(mut row) = row {
        if row["fingerprint"] != hash {
            return Err(Error::new(409, "TRANSACTION_ID_REUSED"));
        }
        row.as_object_mut()
            .ok_or_else(Error::internal)?
            .remove("fingerprint");
        Ok(Some(row))
    } else {
        Ok(None)
    }
}
pub(crate) async fn persist(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    current: &Value,
    command: &Value,
    p: &Protocol,
) -> Result<Value> {
    let revision = current["revision"].as_u64().ok_or_else(Error::internal)?;
    let guidance = Guidance::from_settings(&organization::modeling_guidance(tx, a).await?);
    let next = modeling::apply_with(&current["document"], revision, command, p, guidance)?;
    catalog::validate_creation(tx, a, doc, &current["document"], &next, p).await?;
    let libraries = p.required_libraries(&current["libraries"], &next)?;
    let rev = revision + 1;
    db::execute(
        tx,
        "INSERT INTO modeling_documents(org_id,id,package_version,libraries,title,\
         revision) \
         VALUES($1,$2,$3,$4,$5,$6) \
         ON CONFLICT(org_id,id) \
         DO UPDATE SET title=excluded.title,revision=excluded.revision,\
         libraries=excluded.libraries",
        &[
            id(a.org),
            id(doc),
            text(string(&p.metadata, "packageVersion")?),
            json(&libraries),
            text(string(&next, "title")?),
            Param::Int(rev as i64),
        ],
    )
    .await?;
    let mutations = command["mutations"].as_array().ok_or_else(Error::invalid)?;
    let affected: HashSet<_> = mutations
        .iter()
        .filter(|m| m["type"] != "title")
        .filter_map(|m| {
            if m["type"] == "set" {
                m["id"].as_str()
            } else {
                m["element"]["id"].as_str()
            }
        })
        .collect();
    let remaining: HashSet<_> = next["nodes"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .chain(next["edges"].as_array().ok_or_else(Error::invalid)?)
        .filter_map(|v| v["id"].as_str())
        .collect();
    let removed: Vec<String> = affected
        .difference(&remaining)
        .map(|s| s.to_string())
        .collect();
    if !removed.is_empty() {
        db::execute(
            tx,
            "DELETE FROM modeling_elements \
             WHERE org_id=$1 AND document_id=$2 AND id=ANY($3::text[])",
            &[id(a.org), id(doc), Param::Texts(removed.clone())],
        )
        .await?;
    }
    let mut changed = Vec::new();
    let mut order = Vec::new();
    for (kind, key) in [("node", "nodes"), ("edge", "edges")] {
        for (ordinal, e) in next[key]
            .as_array()
            .ok_or_else(Error::invalid)?
            .iter()
            .enumerate()
        {
            order.push(json!({"id":e["id"],"ordinal":ordinal}));
            if !affected.contains(string(e, "id")?) {
                continue;
            }
            changed.push(json!({"id":e["id"],"ordinal":ordinal,"kind":kind,"type":if kind=="node"{&e["shapeId"]}else{&e["kind"]},"semantic_type":if kind=="node"{p.shape(string(e,"shapeId")?).map(|s|s["semanticType"].clone()).unwrap_or(Value::Null)}else{Value::Null},"label":e["label"],"parent_id":e["parentId"],"attached_to_id":e["attachedToId"],"source_id":e["sourceNodeId"],"target_id":e["targetNodeId"],"position":e["position"],"size":e["size"],"source_port":e["sourcePort"],"target_port":e["targetPort"],"source_anchor":e["sourceAnchor"],"target_anchor":e["targetAnchor"],"waypoints":e["waypoints"],"label_offset":e["labelOffset"],"label_position":e["labelPosition"],"properties":e["properties"],"style":e["style"]}));
        }
    }
    if !changed.is_empty() {
        db::execute(
            tx,
            "INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,\
             semantic_type,label,parent_id,attached_to_id,source_id,target_id,position,size,\
             source_port,target_port,source_anchor,target_anchor,waypoints,label_offset,\
             label_position,properties,style) \
             SELECT $1,$2,e.* \
             FROM jsonb_to_recordset($3::jsonb) AS e(id text,ordinal integer,kind text,\
             type text,semantic_type text,label text,parent_id text,attached_to_id text,\
             source_id text,target_id text,position jsonb,size jsonb,source_port text,\
             target_port text,source_anchor jsonb,target_anchor jsonb,waypoints jsonb,\
             label_offset jsonb,label_position jsonb,properties jsonb,style jsonb) \
             ON CONFLICT(org_id,document_id,id) \
             DO UPDATE SET ordinal=excluded.ordinal,kind=excluded.kind,type=excluded.type,\
             semantic_type=excluded.semantic_type,label=excluded.label,\
             parent_id=excluded.parent_id,attached_to_id=excluded.attached_to_id,\
             source_id=excluded.source_id,target_id=excluded.target_id,\
             position=excluded.position,size=excluded.size,source_port=excluded.source_port,\
             target_port=excluded.target_port,source_anchor=excluded.source_anchor,\
             target_anchor=excluded.target_anchor,waypoints=excluded.waypoints,\
             label_offset=excluded.label_offset,label_position=excluded.label_position,\
             properties=excluded.properties,style=excluded.style",
            &[id(a.org), id(doc), json(&json!(changed))],
        )
        .await?;
    }
    if !removed.is_empty() {
        db::execute(
            tx,
            "UPDATE modeling_elements AS e \
             SET ordinal=o.ordinal \
             FROM jsonb_to_recordset($3::jsonb) AS o(id text,ordinal integer) \
             WHERE e.org_id=$1 AND e.document_id=$2 AND e.id=o.id",
            &[id(a.org), id(doc), json(&json!(order))],
        )
        .await?;
    }
    db::execute(
        tx,
        "INSERT INTO modeling_commits(org_id,document_id,transaction_id,revision,\
         actor_id,fingerprint,payload) \
         VALUES($1,$2,$3,$4,$5,$6,$7)",
        &[
            id(a.org),
            id(doc),
            id(auth::uuid(&command["id"])?),
            Param::Int(rev as i64),
            id(a.user),
            text(fingerprint(command)?),
            json(command),
        ],
    )
    .await?;
    db::execute(
        tx,
        "UPDATE processes SET updated_at=now() WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(doc)],
    )
    .await?;
    super::journal::record(tx, a, doc, rev, command).await?;
    Ok(json!({"revision":rev,"transaction":command}))
}
fn projection(row: &Value) -> Value {
    json!({"id":row["id"],"kind":row["kind"],"type":row["type"],"semanticType":row["semantic_type"],"label":row["label"],"parentId":row["parent_id"],"sourceId":row["source_id"],"targetId":row["target_id"],"properties":row["properties"]})
}
pub(crate) async fn search(tx: &mut Tx, a: &Actor, doc: Uuid, q: &Value) -> Result<Value> {
    catalog::process_access(tx, a, doc, false).await?;
    // The elements of the work in progress; a reader gets the published document.
    super::reading::current_only(tx, a, doc).await?;
    let mut params = vec![id(a.org), id(doc)];
    let mut clauses = db::Statement::new("org_id=$1 AND document_id=$2");
    for (k, column) in [
        ("kind", "kind"),
        ("type", "type"),
        ("semanticType", "semantic_type"),
        ("parentId", "parent_id"),
    ] {
        if let Some(s) = q[k].as_str() {
            params.push(text(s));
            clauses = clauses
                .push(" AND ")
                .push(column)
                .push("=$")
                .number(params.len());
        }
    }
    if let Some(s) = q["after"].as_str() {
        params.push(text(s));
        clauses = clauses.push(" AND id COLLATE \"C\">$").number(params.len());
    }
    if let Some(s) = q["search"].as_str() {
        params.push(text(s));
        clauses = clauses
            .push(" AND strpos(lower(label),lower($")
            .number(params.len())
            .push("))>0");
    }
    if let Some(k) = q["propertyKey"].as_str() {
        let raw = q["propertyValue"].as_str().ok_or_else(Error::invalid)?;
        let value = match q["propertyType"].as_str().unwrap_or("string") {
            "string" => json!(raw),
            "boolean" if ["true", "false"].contains(&raw) => json!(raw == "true"),
            "null" if raw == "null" => Value::Null,
            "number" => {
                let n = raw.parse::<f64>().map_err(|_| Error::invalid())?;
                if !n.is_finite() || n.abs() > 1e6 {
                    return Err(Error::invalid());
                }
                json!(n)
            }
            _ => return Err(Error::invalid()),
        };
        params.push(json(&json!({k:value})));
        clauses = clauses
            .push(" AND properties @> $")
            .number(params.len())
            .push("::jsonb");
    }
    let limit = q["limit"].as_u64().unwrap_or(50) as usize;
    params.push(Param::Int((limit + 1) as i64));
    let rows = db::rows(
        tx,
        db::Statement::new("")
            .push("SELECT * FROM modeling_elements WHERE ")
            .append(&clauses)
            .push(" ORDER BY id COLLATE \"C\" LIMIT $")
            .number(params.len()),
        &params,
    )
    .await?;
    Ok(
        json!({"elements":rows.iter().take(limit).map(projection).collect::<Vec<_>>(),"next":if rows.len()>limit{rows[limit-1]["id"].clone()}else{Value::Null}}),
    )
}
pub(crate) async fn neighborhood(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    element: &str,
) -> Result<Value> {
    catalog::process_access(tx, a, doc, false).await?;
    super::reading::current_only(tx, a, doc).await?;
    let own = db::one(
        tx,
        "SELECT * FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
        &[id(a.org), id(doc), text(element)],
    )
    .await?;
    let related = db::rows(
        tx,
        "SELECT * \
         FROM modeling_elements \
         WHERE org_id=$1 AND document_id=$2 AND (parent_id=$3 OR source_id=$3 \
         OR target_id=$3 OR id=$4 OR id=$5 OR id=$6) \
         ORDER BY id \
         LIMIT 101",
        &[
            id(a.org),
            id(doc),
            text(element),
            db::nullable(&own["parent_id"]),
            db::nullable(&own["source_id"]),
            db::nullable(&own["target_id"]),
        ],
    )
    .await?;
    let rows = &related[..related.len().min(100)];
    let connections: Vec<_> = rows
        .iter()
        .filter(|r| r["source_id"] == element || r["target_id"] == element)
        .collect();
    let ids = connections
        .iter()
        .flat_map(|r| [r["source_id"].as_str(), r["target_id"].as_str()])
        .flatten()
        .filter(|s| *s != element)
        .map(str::to_owned)
        .collect();
    let neighbors = db::rows(
        tx,
        "SELECT * \
         FROM modeling_elements \
         WHERE org_id=$1 AND document_id=$2 AND id=ANY($3::text[]) \
         ORDER BY id \
         LIMIT 101",
        &[id(a.org), id(doc), Param::Texts(ids)],
    )
    .await?;
    let parent = rows
        .iter()
        .find(|r| r["id"] == own["parent_id"])
        .map(projection)
        .unwrap_or(Value::Null);
    let adjacent = if own["kind"] == "edge" {
        rows.iter()
            .filter(|r| r["id"] == own["source_id"] || r["id"] == own["target_id"])
            .map(projection)
            .collect::<Vec<_>>()
    } else {
        neighbors.iter().take(100).map(projection).collect()
    };
    Ok(
        json!({"element":projection(&own),"parent":parent,"children":rows.iter().filter(|r|r["parent_id"]==element).map(projection).collect::<Vec<_>>(),"connections":connections.into_iter().map(projection).collect::<Vec<_>>(),"neighbors":adjacent,"truncated":related.len()>100||neighbors.len()>100}),
    )
}

/// Only for a freshly created process in the same uncommitted transaction.
/// Reuses the native reducer, structured persistence and journal; never replaces an existing graph.
/// Gives a catalogue entry its (empty) diagram. The entry existed without
/// one; from now on it opens in the editor. Same right as editing the diagram;
/// 409 when the entry already has a diagram.
pub(crate) async fn create_empty(tx: &mut Tx, a: &Actor, doc: Uuid, p: &Protocol) -> Result<()> {
    let (name, _) = catalog::process_access(tx, a, doc, true).await?;
    let inserted = db::execute(
        tx,
        "INSERT INTO modeling_documents(org_id,id,package_version,libraries,title,\
         revision) \
         VALUES($1,$2,$3,$4,$5,0) \
         ON CONFLICT(org_id,id) \
         DO NOTHING",
        &[
            id(a.org),
            id(doc),
            text(string(&p.metadata, "packageVersion")?),
            json(&p.metadata["libraries"]),
            text(&name),
        ],
    )
    .await?;
    if inserted != 1 {
        return Err(Error::new(409, "DIAGRAM_EXISTS"));
    }
    // Under a circuit a diagram is a draft until a version of it is published, even
    // when the entry was a plain row that readers could see.
    if super::reviews::enabled(tx, a, doc).await? {
        super::versions::sync_status(tx, a, doc).await?;
    }
    Ok(())
}
pub(crate) async fn import_new(
    tx: &mut Tx,
    a: &Actor,
    id: Uuid,
    source: &Value,
    p: &Protocol,
) -> Result<()> {
    let mut document = source.clone();
    let object = document.as_object_mut().ok_or_else(Error::invalid)?;
    object.insert("id".into(), json!(id));
    modeling::validate(&document, p)?;
    let current = snapshot(tx, a, id, true, p).await?;
    let mut mutations = Vec::new();
    if document["title"] != current["document"]["title"] {
        mutations.push(
            json!({"type":"title","before":current["document"]["title"],"after":document["title"]}),
        );
    }
    for (kind, key) in [("node", "nodes"), ("edge", "edges")] {
        for element in document[key].as_array().ok_or_else(Error::invalid)? {
            mutations.push(json!({"type":"add","kind":kind,"element":element}));
        }
    }
    if !mutations.is_empty() {
        let command = json!({"protocolVersion":1,"id":Uuid::new_v4(),"documentId":id,"baseRevision":0,"mutations":mutations});
        persist(tx, a, id, &current, &command, p).await?;
    }
    Ok(())
}

/// Authorized occurrence identity for business modules, without exporting private tables.
pub async fn element_context(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    element: Option<&str>,
    write: bool,
) -> Result<Value> {
    let (_, editable) = catalog::process_access(tx, a, process, write).await?;
    if let Some(element) = element {
        db::one(
            tx,
            "SELECT id \
             FROM modeling_elements \
             WHERE org_id=$1 AND document_id=$2 AND id=$3 AND kind='node'",
            &[id(a.org), id(process), text(element)],
        )
        .await?;
    }
    let head = head_revision(tx, a, process).await?;
    Ok(
        json!({"editable":editable,"documentRevision":head.first().map(|r|r["revision"].clone()).unwrap_or(json!(0))}),
    )
}

/// The native head, kept as it is until the end of the transaction so that what is read
/// next agrees with it. A preview reads one snapshot instead: it may not lock (ADR 0054).
pub(crate) async fn head_revision(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Vec<Value>> {
    let statement = if tx.viewing() {
        "SELECT revision FROM modeling_documents WHERE org_id=$1 AND id=$2"
    } else {
        "SELECT revision FROM modeling_documents WHERE org_id=$1 AND id=$2 FOR SHARE"
    };
    db::rows(tx, statement, &[id(a.org), id(process)]).await
}

/// Resolve surviving native node identities for a host-owned sidecar in the current transaction.
pub async fn existing_node_ids(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    ids: Vec<String>,
) -> Result<HashSet<String>> {
    catalog::process_access(tx, a, process, false).await?;
    Ok(db::rows(
        tx,
        "SELECT id \
         FROM modeling_elements \
         WHERE org_id=$1 AND document_id=$2 AND kind='node' AND id=ANY($3::text[])",
        &[id(a.org), id(process), Param::Texts(ids)],
    )
    .await?
    .iter()
    .filter_map(|r| r["id"].as_str().map(str::to_owned))
    .collect())
}

/// Authorized occurrence identity and label for a host-owned discussion.
#[cfg(feature = "feedback")]
pub(crate) async fn feedback_target(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    element: Option<&str>,
) -> Result<Value> {
    // Someone who reads the published copy attaches feedback to its
    // elements only, under the label they read.
    match super::reading::shown(tx, a, process).await? {
        super::reading::Shown::Current => {}
        shown => {
            return match element {
                None => Ok(json!({"label":null})),
                Some(element) => shown
                    .label(element)
                    .map(|label| json!({"label":label}))
                    .ok_or_else(|| Error::new(404, "NOT_FOUND")),
            };
        }
    }
    element_context(tx, a, process, element, false).await?;
    match element {
        None => Ok(json!({"label":null})),
        Some(e) => {
            db::one(
                tx,
                "SELECT label \
                 FROM modeling_elements \
                 WHERE org_id=$1 AND document_id=$2 AND id=$3 AND kind='node'",
                &[id(a.org), id(process), text(e)],
            )
            .await
        }
    }
}
