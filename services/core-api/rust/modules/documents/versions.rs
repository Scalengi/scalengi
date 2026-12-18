//! The draft of a diagram, its proposal in approval and the frozen copies that were in force
//! (ADR 0043).
use super::public::{
    fingerprint, link_revision, link_snapshot, responsibility_revision, responsibility_snapshot,
    snapshot, visible_links,
};
use crate::{
    domain::modeling,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json as param_json, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
        organization::public as org,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use uuid::Uuid;

const SUMMARY: &str = "id,number,status,state_version AS \"stateVersion\",document_revision AS \"documentRevision\",process_version AS \"processVersion\",responsibility_revision AS \"responsibilityRevision\",link_revision AS \"linkRevision\",metadata->>'name' AS name,created_by AS \"createdBy\",created_at AS \"createdAt\",updated_at AS \"updatedAt\",published_at AS \"publishedAt\",superseded_at AS \"supersededAt\"";

pub(super) async fn heads(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<(Value, Value, Value)> {
    let metadata = catalog::process_record(tx, a, process).await?;
    let rows = db::rows(
        tx,
        "SELECT revision FROM modeling_documents WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok((
        metadata["version"].clone(),
        rows.first()
            .map(|r| r["revision"].clone())
            .unwrap_or(json!(0)),
        responsibility_revision(tx, a, process).await?,
    ))
}
fn with_outdated(
    mut row: Value,
    metadata: &Value,
    revision: &Value,
    responsibilities: &Value,
) -> Value {
    row["outdated"] = json!(
        row["processVersion"] != *metadata
            || row["documentRevision"] != *revision
            || row["responsibilityRevision"] != *responsibilities
    );
    row
}
/// Whether the work in progress changed since a copy.
pub(super) async fn changed_since(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    copy: &Value,
    p: &Protocol,
) -> Result<bool> {
    let (metadata, revision, responsibilities) = heads(tx, a, process).await?;
    let moved = with_outdated(copy.clone(), &metadata, &revision, &responsibilities)["outdated"]
        == true
        || copy["linkRevision"] != link_revision(tx, a, process).await?;
    if !moved {
        return Ok(false);
    }
    // A write that leaves the content as it was (a status change, a draft dropped on
    // archiving, a restore of the same content) is no draft: compare the content.
    let frozen = db::one(
        tx,
        "SELECT snapshot,responsibilities,links,metadata \
         FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(auth::uuid(&copy["id"])?)],
    )
    .await?;
    let current = snapshot(tx, a, process, false, p).await?;
    Ok(current["document"] != frozen["snapshot"]["document"]
        || responsibility_snapshot(tx, a, process).await? != frozen["responsibilities"]
        || link_snapshot(tx, a, process).await? != frozen["links"]
        || !super::changes::record_changes(
            &frozen["metadata"],
            &catalog::process_record(tx, a, process).await?,
        )
        .is_empty())
}
async fn summary(tx: &mut Tx, a: &Actor, process: Uuid, version: Uuid) -> Result<Value> {
    db::one(
        tx,
        db::Statement::new("")
            .push("SELECT ")
            .push(SUMMARY)
            .push(" FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3"),
        &[id(a.org), id(process), id(version)],
    )
    .await
}
pub(crate) async fn version(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    p: &Protocol,
) -> Result<Value> {
    super::reviews::history_access(tx, a, process, Some(version)).await?;
    // Copies that never came into force are internal, except the one in approval.
    let shown = db::rows(
        tx,
        "SELECT 1 FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3 \
         AND (published_at IS NOT NULL OR status='review') AND removed_at IS NULL",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    if shown.is_empty() {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    let (metadata_version, revision, responsibilities_revision) = heads(tx, a, process).await?;
    let row = db::one(
        tx,
        "SELECT snapshot,metadata,responsibilities,links \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    if !p.accepts_document_package(&row["snapshot"]["packageVersion"])
        || !p.declares_shapes(&row["snapshot"]["libraries"], &row["snapshot"]["document"])
    {
        return Err(Error::new(409, "MODELING_VERSION_INCOMPATIBLE"));
    }
    modeling::validate(&row["snapshot"]["document"], p)?;
    let mut events = db::rows(
        tx,
        "SELECT sequence,actor_id AS \"actorId\",action,from_status AS \"fromStatus\",\
         to_status AS \"toStatus\",reason,stage::int AS stage,\
         created_at AS \"createdAt\" \
         FROM process_version_events \
         WHERE org_id=$1 AND process_id=$2 AND version_id=$3 \
         ORDER BY sequence",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    // Who did each step of the history.
    let actors = events
        .iter()
        .filter_map(|e| auth::uuid(&e["actorId"]).ok())
        .collect::<Vec<_>>();
    let names = org::labels(tx, a, actors, vec![]).await?;
    for event in &mut events {
        let key = event["actorId"].as_str().unwrap_or("").to_owned();
        event["actorName"] = names.get(&key).cloned().unwrap_or(Value::Null);
    }
    let mut summary = with_outdated(
        summary(tx, a, process, version).await?,
        &metadata_version,
        &revision,
        &responsibilities_revision,
    );
    if summary["linkRevision"] != link_revision(tx, a, process).await? {
        summary["outdated"] = json!(true);
    }
    let (links, unavailable) = visible_links(tx, a, &row["links"], Some(process)).await?;
    Ok(
        json!({"version":summary,"snapshot":row["snapshot"],"metadata":row["metadata"],"responsibilities":row["responsibilities"],"links":links,"unavailableLinks":unavailable,"events":events}),
    )
}
struct Transition<'a> {
    action: &'a str,
    from: Option<&'a str>,
    to: &'a str,
    reason: &'a str,
    /// The step an approval agreed to.
    stage: Option<i64>,
    /// The decision was taken by an administrator in place of the step's validators.
    as_administrator: bool,
}
async fn event(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    sequence: i64,
    transition: &Transition<'_>,
) -> Result<()> {
    db::execute(
        tx,
        "INSERT INTO process_version_events(org_id,process_id,version_id,sequence,\
         actor_id,action,from_status,to_status,reason,stage) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text::smallint)",
        &[
            id(a.org),
            id(process),
            id(version),
            Param::Int(sequence),
            id(a.user),
            text(transition.action),
            Param::Text(transition.from.map(str::to_owned)),
            text(transition.to),
            text(transition.reason),
            Param::Text(transition.stage.map(|stage| stage.to_string())),
        ],
    )
    .await?;
    // An intermediate approval is the agreement of one step, not the validation.
    let code = if transition.action == "approve" && transition.to == "review" {
        "process.version.stage_approved".to_owned()
    } else {
        format!("process.version.{}", transition.action)
    };
    // Which version, and in which round of review, the decision concerns.
    let which = db::one(
        tx,
        "SELECT v.number,(SELECT max(r.round) FROM process_reviews r \
         WHERE r.org_id=v.org_id AND r.process_id=v.process_id \
         AND r.version_id=v.id) AS round \
         FROM process_versions v \
         WHERE v.org_id=$1 AND v.process_id=$2 AND v.id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    let mut detail = json!({"version":which["number"],"versionId":version.to_string(),"before":transition.from,"after":transition.to,"reason":transition.reason});
    if !which["round"].is_null() && ["submit", "approve", "reject"].contains(&transition.action) {
        detail["round"] = which["round"].clone();
    }
    if let Some(stage) = transition.stage {
        detail["stage"] = json!(stage + 1);
    }
    if transition.as_administrator {
        detail["asAdministrator"] = json!(true);
    }
    auth::audit_detail(tx, a, &code, process, None, detail).await
}
/// The backup copy of a restore keeps the work even when a version already holds it.
pub(crate) async fn capture_backup(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    input: &Value,
    p: &Protocol,
) -> Result<Value> {
    capture(tx, a, process, input, p, true).await
}
async fn capture(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    input: &Value,
    p: &Protocol,
    unchanged: bool,
) -> Result<Value> {
    catalog::process_access(tx, a, process, true).await?;
    let request_id = auth::uuid(&input["requestId"])?;
    let hash = fingerprint(&json!({"actor":a.user,"input":input}))?;
    let previous = db::rows(
        tx,
        "SELECT id,fingerprint \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND request_id=$3",
        &[id(a.org), id(process), id(request_id)],
    )
    .await?;
    if let Some(row) = previous.first() {
        if row["fingerprint"] != hash {
            return Err(Error::new(409, "VERSION_REQUEST_REUSED"));
        }
        return Ok(json!({"id":row["id"]}));
    }
    let mut captured = snapshot(tx, a, process, false, p).await?;
    let record = catalog::process_record(tx, a, process).await?;
    if captured["revision"] != input["documentRevision"]
        || record["version"] != input["processVersion"]
        || responsibility_revision(tx, a, process).await? != input["responsibilityRevision"]
        || link_revision(tx, a, process).await? != input["linkRevision"]
    {
        return Err(Error::new(409, "VERSION_CAPTURE_CONFLICT"));
    }
    let next = db::one(
        tx,
        "SELECT COALESCE(max(number),0)+1 AS next \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    let number = next["next"].as_i64().ok_or_else(Error::internal)?;
    if number > 1000 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    // A copy of the same work as the last version adds nothing.
    if !unchanged {
        let last = db::rows(
            tx,
            "SELECT number \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND document_revision=$3 \
             AND process_version=$4 AND responsibility_revision=$5 AND link_revision=$6 \
             AND number=(SELECT max(number) FROM process_versions \
             WHERE org_id=$1 AND process_id=$2)",
            &[
                id(a.org),
                id(process),
                Param::Int(
                    input["documentRevision"]
                        .as_i64()
                        .ok_or_else(Error::invalid)?,
                ),
                Param::Int(
                    input["processVersion"]
                        .as_i64()
                        .ok_or_else(Error::invalid)?,
                ),
                Param::Int(
                    input["responsibilityRevision"]
                        .as_i64()
                        .ok_or_else(Error::invalid)?,
                ),
                Param::Int(input["linkRevision"].as_i64().ok_or_else(Error::invalid)?),
            ],
        )
        .await?;
        if !last.is_empty() {
            return Err(Error::new(409, "VERSION_UNCHANGED"));
        }
    }
    // Personal favorites and activity timestamps are deliberately excluded from shared copies.
    let metadata = json!({"name":record["name"],"description":record["description"],"status":record["status"],"categoryId":record["categoryId"],"catalogId":record["catalogId"],"ownerId":record["ownerId"],"version":record["version"]});
    captured["editable"] = json!(false);
    let version = Uuid::new_v4();
    let captured_responsibilities = responsibility_snapshot(tx, a, process).await?;
    let captured_links = link_snapshot(tx, a, process).await?;
    db::execute(
        tx,
        "INSERT INTO process_versions(org_id,process_id,id,number,request_id,created_by,\
         fingerprint,document_revision,process_version,snapshot,metadata,\
         responsibility_revision,responsibilities,link_revision,links) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
        &[
            id(a.org),
            id(process),
            id(version),
            Param::Int(number),
            id(request_id),
            id(a.user),
            text(hash),
            Param::Int(
                input["documentRevision"]
                    .as_i64()
                    .ok_or_else(Error::invalid)?,
            ),
            Param::Int(
                input["processVersion"]
                    .as_i64()
                    .ok_or_else(Error::invalid)?,
            ),
            param_json(&captured),
            param_json(&metadata),
            Param::Int(
                input["responsibilityRevision"]
                    .as_i64()
                    .ok_or_else(Error::invalid)?,
            ),
            param_json(&captured_responsibilities),
            Param::Int(input["linkRevision"].as_i64().ok_or_else(Error::invalid)?),
            param_json(&captured_links),
        ],
    )
    .await?;
    event(
        tx,
        a,
        process,
        version,
        1,
        &Transition {
            action: "capture",
            from: None,
            to: "draft",
            reason: "",
            stage: None,
            as_administrator: false,
        },
    )
    .await?;
    Ok(json!({"id":version}))
}
async fn change(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    row: &Value,
    transition: Transition<'_>,
) -> Result<()> {
    let state = row["stateVersion"].as_i64().ok_or_else(Error::internal)?;
    if state >= 200 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    // Only from the state read: of two people acting at once, the second is told
    // the proposal moved instead of hitting the event key.
    let changed = db::execute(
        tx,
        "UPDATE process_versions \
         SET status=$4,state_version=state_version+1,updated_at=now(),\
         published_at=CASE WHEN $4='published' THEN now() ELSE published_at END,\
         superseded_at=CASE WHEN $5 THEN now() ELSE superseded_at END \
         WHERE org_id=$1 AND process_id=$2 AND id=$3 AND state_version=$6",
        &[
            id(a.org),
            id(process),
            id(version),
            text(transition.to),
            Param::Bool(transition.action == "supersede" && transition.from == Some("published")),
            Param::Int(state),
        ],
    )
    .await?;
    if changed == 0 {
        return Err(Error::new(409, "DRAFT_STATE_CONFLICT"));
    }
    event(tx, a, process, version, state + 1, &transition).await
}
/// The copy given to approval, while the draft is in approval.
async fn proposal(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Option<Value>> {
    Ok(db::rows(
        tx,
        db::Statement::new("").push("SELECT ").push(SUMMARY).push(
            " \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND status='review' \
             ORDER BY number DESC \
             LIMIT 1",
        ),
        &[id(a.org), id(process)],
    )
    .await?
    .into_iter()
    .next())
}
/// The version in force.
async fn in_force(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Option<Value>> {
    Ok(db::rows(
        tx,
        db::Statement::new("").push("SELECT ").push(SUMMARY).push(
            " \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND status='published' \
             LIMIT 1",
        ),
        &[id(a.org), id(process)],
    )
    .await?
    .into_iter()
    .next())
}
/// Whether the draft differs from the version in force (always, before a first publication).
async fn differs(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    published: Option<&Value>,
    p: &Protocol,
) -> Result<bool> {
    match published {
        Some(copy) => changed_since(tx, a, process, copy, p).await,
        None => Ok(true),
    }
}
/// The last refusal, while the draft has not been submitted, withdrawn or published since.
async fn refusal(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    let last = db::rows(
        tx,
        "SELECT action,reason,actor_id AS \"actorId\",created_at AS \"createdAt\" \
         FROM process_version_events \
         WHERE org_id=$1 AND process_id=$2 \
         AND action IN ('submit','reject','withdraw','publish') \
         ORDER BY created_at DESC,sequence DESC \
         LIMIT 1",
        &[id(a.org), id(process)],
    )
    .await?;
    let Some(mut row) = last.into_iter().next().filter(|r| r["action"] == "reject") else {
        return Ok(Value::Null);
    };
    let actor = auth::uuid(&row["actorId"])?;
    row["actorName"] = org::labels(tx, a, vec![actor], vec![])
        .await?
        .remove(&actor.to_string())
        .unwrap_or(Value::Null);
    if let Some(object) = row.as_object_mut() {
        object.remove("action");
    }
    Ok(row)
}
/// The draft of a diagram: its state, the proposal in approval and what the actor may do.
/// Readers only ever see the published version.
/// Authors, managers and the validators of the open proposal read the draft; readers
/// only ever see the published version.
pub(super) async fn draft_access(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Option<Value>> {
    let open = proposal(tx, a, process).await?;
    let open_id = open.as_ref().map(|v| auth::uuid(&v["id"])).transpose()?;
    match super::reviews::history_access(tx, a, process, open_id).await {
        Ok(()) => Ok(open),
        Err(e) if e.kind == crate::error::Kind::Forbidden => {
            Err(Error::new(403, "PUBLISHED_VERSION_ONLY"))
        }
        Err(e) => Err(e),
    }
}
pub(crate) async fn draft(tx: &mut Tx, a: &Actor, process: Uuid, p: &Protocol) -> Result<Value> {
    let open = draft_access(tx, a, process).await?;
    let open_id = open.as_ref().map(|v| auth::uuid(&v["id"])).transpose()?;
    let context = catalog::process_context(tx, a, process, p).await?;
    // Submitting and withdrawing follow the right to edit; publishing without a
    // workflow follows Manage. Only restoring an earlier version has its own right.
    let editable = context["editable"] == true;
    let manageable = a.can("process.edit") && catalog::manages(tx, a, process).await?;
    let circuit = super::reviews::enabled(tx, a, process).await?;
    let published = in_force(tx, a, process).await?;
    let changed = differs(tx, a, process, published.as_ref(), p).await?;
    let (metadata, revision, responsibilities) = heads(tx, a, process).await?;
    let outdated = |copy: Option<Value>| {
        copy.map(|row| with_outdated(row, &metadata, &revision, &responsibilities))
    };
    let (open, published) = (outdated(open), outdated(published));
    let progress = match open_id {
        Some(version) => super::reviews::progress(tx, a, process, version).await?,
        None => Value::Null,
    };
    let refused = if open.is_none() {
        refusal(tx, a, process).await?
    } else {
        Value::Null
    };
    // Who last changed the drawing, for the banner of the published version.
    let last_edit = match db::rows(
        tx,
        "SELECT actor_id AS \"actorId\",created_at AS \"at\" \
         FROM modeling_commits \
         WHERE org_id=$1 AND document_id=$2 \
         ORDER BY revision DESC \
         LIMIT 1",
        &[id(a.org), id(process)],
    )
    .await?
    .into_iter()
    .next()
    {
        Some(row) => {
            let actor = auth::uuid(&row["actorId"])?;
            let name = org::labels(tx, a, vec![actor], vec![])
                .await?
                .remove(&actor.to_string())
                .unwrap_or(Value::Null);
            json!({"actorName": name, "at": row["at"]})
        }
        None => Value::Null,
    };
    Ok(json!({
        "state": if open.is_some() { "in_approval" } else { "in_progress" },
        "circuit": circuit,
        "editable": editable,
        "manageable": manageable,
        "changed": changed,
        "proposal": open,
        "progress": progress,
        "refusal": refused,
        "lastEdit": last_edit,
        "published": published,
        "canSubmit": circuit && open.is_none() && editable && changed,
        "canPublish": !circuit && open.is_none() && manageable && changed,
        "canWithdraw": open.is_some() && (editable || manageable),
        "processVersion": metadata,
        "documentRevision": revision,
        "responsibilityRevision": responsibilities,
        "linkRevision": link_revision(tx, a, process).await?,
    }))
}
/// The versions that were in force, newest first.
pub(crate) async fn history(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    q: &Value,
    _p: &Protocol,
) -> Result<Value> {
    super::reviews::history_access(tx, a, process, None).await?;
    let search = string(q, "search")?;
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    let params = [
        id(a.org),
        id(process),
        text(search),
        Param::Int(limit),
        Param::Int((page - 1) * limit),
    ];
    let versions = db::rows(
        tx,
        db::Statement::new("").push("SELECT ").push(SUMMARY).push(
            " \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND published_at IS NOT NULL AND removed_at IS NULL \
             AND strpos(lower(metadata->>'name'),lower($3))>0 \
             ORDER BY published_at DESC,number DESC \
             LIMIT $4 \
             OFFSET $5",
        ),
        &params,
    )
    .await?;
    let count = db::one(
        tx,
        "SELECT count(*)::int AS total \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND published_at IS NOT NULL AND removed_at IS NULL \
         AND strpos(lower(metadata->>'name'),lower($3))>0",
        &params[..3],
    )
    .await?;
    // The version each restored one came from.
    let sources = db::rows(
        tx,
        "SELECT v.id::text AS version,r.number \
         FROM process_versions v \
         JOIN process_versions r ON r.org_id=v.org_id AND r.process_id=v.process_id \
         AND r.id=v.restored_from \
         WHERE v.org_id=$1 AND v.process_id=$2",
        &params[..2],
    )
    .await?;
    // Who published each version.
    let mut versions = versions;
    let authors = db::rows(
        tx,
        "SELECT DISTINCT ON (version_id) version_id::text AS version,actor_id AS \"actorId\" \
         FROM process_version_events \
         WHERE org_id=$1 AND process_id=$2 AND action='publish' \
         ORDER BY version_id,sequence",
        &params[..2],
    )
    .await?;
    let ids = authors
        .iter()
        .filter_map(|r| auth::uuid(&r["actorId"]).ok())
        .collect::<Vec<_>>();
    let names = org::labels(tx, a, ids, vec![]).await?;
    let (metadata, revision, responsibilities) = heads(tx, a, process).await?;
    for version in &mut versions {
        *version = with_outdated(version.take(), &metadata, &revision, &responsibilities);
        version["restoredFrom"] = sources
            .iter()
            .find(|r| r["version"] == version["id"])
            .map_or(Value::Null, |r| r["number"].clone());
        let author = authors.iter().find(|r| r["version"] == version["id"]);
        version["publishedBy"] = author.map_or(Value::Null, |r| r["actorId"].clone());
        version["publishedByName"] = author
            .and_then(|r| r["actorId"].as_str())
            .and_then(|key| names.get(key).cloned())
            .unwrap_or(Value::Null);
    }
    Ok(json!({"versions":versions,"total":count["total"],"page":page,"limit":limit}))
}
/// Freezes the draft as it is now, for a proposal or a publication.
async fn freeze(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    request: Uuid,
    p: &Protocol,
) -> Result<Uuid> {
    let (metadata, revision, responsibilities) = heads(tx, a, process).await?;
    let input = json!({
        "requestId": request,
        "processVersion": metadata,
        "documentRevision": revision,
        "responsibilityRevision": responsibilities,
        "linkRevision": link_revision(tx, a, process).await?,
    });
    auth::uuid(&capture(tx, a, process, &input, p, true).await?["id"])
}
/// After a change to a draft in approval (backlog item 32): a change of meaning freezes a
/// new proposal, restarts the round on it from the first step, notifies that step again and
/// records the writer as a contributor. A layout change leaves the proposal and its
/// approvals as they are; it stays in the draft.
pub(crate) async fn follow_draft(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    p: &Protocol,
) -> Result<()> {
    let Some(open) = proposal(tx, a, process).await? else {
        return Ok(());
    };
    let previous = auth::uuid(&open["id"])?;
    let copy = db::one(
        tx,
        "SELECT snapshot,responsibilities,links,metadata \
         FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(previous)],
    )
    .await?;
    let current = snapshot(tx, a, process, false, p).await?;
    let record = catalog::process_record(tx, a, process).await?;
    let responsibilities = responsibility_snapshot(tx, a, process).await?;
    let links = link_snapshot(tx, a, process).await?;
    let before = super::changes::Side {
        document: &copy["snapshot"]["document"],
        responsibilities: &copy["responsibilities"],
        links: &copy["links"],
    };
    let after = super::changes::Side {
        document: &current["document"],
        responsibilities: &responsibilities,
        links: &links,
    };
    let meaning = super::changes::compare(&before, &after)
        .iter()
        .any(super::changes::Change::meaning)
        || !super::changes::record_changes(&copy["metadata"], &record).is_empty();
    if !meaning {
        return Ok(());
    }
    // A full history cannot take another proposal: the round goes on as it is.
    let version = match freeze(tx, a, process, Uuid::new_v4(), p).await {
        Ok(version) => version,
        Err(e) if e.code == "CAPACITY_REACHED" => return Ok(()),
        Err(e) => return Err(e),
    };
    change(
        tx,
        a,
        process,
        previous,
        &open,
        Transition {
            action: "revise",
            from: Some("review"),
            to: "draft",
            reason: "",
            stage: None,
            as_administrator: false,
        },
    )
    .await?;
    let row = summary(tx, a, process, version).await?;
    change(
        tx,
        a,
        process,
        version,
        &row,
        Transition {
            action: "revise",
            from: Some("draft"),
            to: "review",
            reason: "",
            stage: None,
            as_administrator: false,
        },
    )
    .await?;
    super::reviews::restart(tx, a, process, previous, version).await?;
    super::reviews::notify_step(tx, a, process, version).await
}
/// Submit, publish, withdraw, approve or refuse the draft.
pub(crate) async fn draft_action(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    action: &str,
    input: &Value,
    p: &Protocol,
) -> Result<Value> {
    act(tx, a, process, action, input, p, true).await
}
/// The demonstration submits a diagram identical to its publication, to show a circuit.
pub(crate) async fn demo_submit(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    input: &Value,
    p: &Protocol,
) -> Result<Value> {
    act(tx, a, process, "submit", input, p, false).await
}
async fn act(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    action: &str,
    input: &Value,
    p: &Protocol,
    require_change: bool,
) -> Result<Value> {
    let reason = string(input, "reason")?;
    // A retried submission or publication answers like the first one.
    if let Some(request) = input.get("requestId").filter(|v| !v.is_null()) {
        let request = auth::uuid(request)?;
        let replay = db::rows(
            tx,
            "SELECT 1 FROM process_versions WHERE org_id=$1 AND process_id=$2 AND request_id=$3",
            &[id(a.org), id(process), id(request)],
        )
        .await?;
        if !replay.is_empty() {
            catalog::process_access(tx, a, process, false).await?;
            auth::audit_unchanged(tx).await?;
            return Ok(json!({"ok":true}));
        }
    }
    let circuit = super::reviews::enabled(tx, a, process).await?;
    let open = proposal(tx, a, process).await?;
    match action {
        "submit" | "publish" => {
            if action == "submit" {
                catalog::process_access(tx, a, process, true).await?;
                if !circuit {
                    return Err(Error::new(409, "VALIDATION_DISABLED"));
                }
            } else {
                catalog::manage_process(tx, a, process, "process.edit").await?;
                if circuit {
                    return Err(Error::new(409, "VALIDATION_REQUIRED"));
                }
            }
            if open.is_some() {
                return Err(Error::new(409, "DRAFT_IN_APPROVAL"));
            }
            let published = in_force(tx, a, process).await?;
            if require_change && !differs(tx, a, process, published.as_ref(), p).await? {
                return Err(Error::new(409, "DRAFT_UNCHANGED"));
            }
            let request = auth::uuid(&input["requestId"])?;
            let version = freeze(tx, a, process, request, p).await?;
            let row = summary(tx, a, process, version).await?;
            if action == "submit" {
                super::reviews::start(tx, a, process, version).await?;
                change(
                    tx,
                    a,
                    process,
                    version,
                    &row,
                    Transition {
                        action: "submit",
                        from: Some("draft"),
                        to: "review",
                        reason: "",
                        stage: None,
                        as_administrator: false,
                    },
                )
                .await?;
                super::reviews::notify_step(tx, a, process, version).await?;
                sync_status(tx, a, process).await?;
            } else {
                supersede_published(tx, a, process, version, &row).await?;
                change(
                    tx,
                    a,
                    process,
                    version,
                    &row,
                    Transition {
                        action: "publish",
                        from: Some("draft"),
                        to: "published",
                        reason: "",
                        stage: None,
                        as_administrator: false,
                    },
                )
                .await?;
                super::reviews::notify_authors(tx, a, process, version, "review.published", "")
                    .await?;
            }
        }
        "withdraw" | "approve" | "reject" => {
            let Some(row) = open else {
                return Err(Error::new(409, "DRAFT_NOT_IN_APPROVAL"));
            };
            let version = auth::uuid(&row["id"])?;
            if action == "withdraw" {
                let (_, editable) = catalog::process_access(tx, a, process, false).await?;
                let manages = a.can("process.edit") && catalog::manages(tx, a, process).await?;
                if !editable && !manages {
                    return Err(Error::new(403, "FORBIDDEN"));
                }
            } else {
                super::reviews::authorize(tx, a, process, version).await?;
            }
            // Each proposal ends at the same state version: the id tells a revision
            // frozen meanwhile from the proposal the person reviewed.
            if row["stateVersion"] != input["stateVersion"]
                || input
                    .get("versionId")
                    .filter(|v| !v.is_null())
                    .is_some_and(|v| *v != row["id"])
            {
                return Err(Error::new(409, "DRAFT_STATE_CONFLICT"));
            }
            if action == "reject" && reason.trim().is_empty() {
                return Err(Error::invalid());
            }
            if action == "withdraw" {
                change(
                    tx,
                    a,
                    process,
                    version,
                    &row,
                    Transition {
                        action: "withdraw",
                        from: Some("review"),
                        to: "draft",
                        reason,
                        stage: None,
                        as_administrator: false,
                    },
                )
                .await?;
            } else {
                let (stage, last, as_administrator) =
                    super::reviews::decide(tx, a, process, version, action, reason).await?;
                let to = match action {
                    "reject" => "draft",
                    _ if last => "approved",
                    _ => "review",
                };
                change(
                    tx,
                    a,
                    process,
                    version,
                    &row,
                    Transition {
                        action,
                        from: Some("review"),
                        to,
                        reason,
                        stage,
                        as_administrator,
                    },
                )
                .await?;
                if action == "reject" {
                    super::reviews::notify_authors(
                        tx,
                        a,
                        process,
                        version,
                        "review.rejected",
                        reason,
                    )
                    .await?;
                } else if last {
                    // The last approval publishes exactly the revision given to approval.
                    supersede_published(tx, a, process, version, &row).await?;
                    let approved = summary(tx, a, process, version).await?;
                    change(
                        tx,
                        a,
                        process,
                        version,
                        &approved,
                        Transition {
                            action: "publish",
                            from: Some("approved"),
                            to: "published",
                            reason: "Published automatically after the last approval",
                            stage: None,
                            as_administrator: false,
                        },
                    )
                    .await?;
                    super::reviews::notify_authors(tx, a, process, version, "review.published", "")
                        .await?;
                } else {
                    super::reviews::notify_step(tx, a, process, version).await?;
                }
            }
            sync_status(tx, a, process).await?;
        }
        _ => return Err(Error::invalid()),
    }
    Ok(json!({"ok":true}))
}
/// The previously published version is archived when another one is published.
async fn supersede_published(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    row: &Value,
) -> Result<()> {
    let published = db::rows(
        tx,
        db::Statement::new("").push("SELECT ").push(SUMMARY).push(
            " \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND status='published' AND id<>$3",
        ),
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    for previous in &published {
        change(
            tx,
            a,
            process,
            auth::uuid(&previous["id"])?,
            previous,
            Transition {
                action: "supersede",
                from: Some("published"),
                to: "archived",
                reason: &format!("Superseded by version {}", row["number"]),
                stage: None,
                as_administrator: false,
            },
        )
        .await?;
    }
    Ok(())
}
/// With a circuit the entry's status follows its versions: in review, published
/// (Actif) or draft; an archived entry stays archived, and an entry without a diagram
/// keeps its status.
pub(crate) async fn sync_status(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<()> {
    db::execute(
        tx,
        "UPDATE processes p \
         SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM modeling_documents d \
         WHERE d.org_id=p.org_id AND d.id=p.id) THEN p.status WHEN EXISTS(SELECT 1 \
         FROM process_versions v \
         WHERE v.org_id=p.org_id AND v.process_id=p.id \
         AND v.status='review') THEN 'review' WHEN EXISTS(SELECT 1 \
         FROM process_versions v \
         WHERE v.org_id=p.org_id AND v.process_id=p.id \
         AND v.status='published') THEN 'active' ELSE 'draft' END \
         WHERE p.org_id=$1 AND p.id=$2 AND p.status<>'archived'",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(())
}

/// Archiving a diagram drops its draft (owner review 2026-12-11): a proposal in
/// approval is withdrawn and, under a workflow, the document goes back to the
/// version in force. Without a workflow there is one document and nothing to drop.
pub(crate) async fn drop_draft(tx: &mut Tx, a: &Actor, process: Uuid, p: &Protocol) -> Result<()> {
    // A proposal outlives a workflow removed meanwhile: withdraw it in every case.
    if let Some(open) = proposal(tx, a, process).await? {
        change(
            tx,
            a,
            process,
            auth::uuid(&open["id"])?,
            &open,
            Transition {
                action: "withdraw",
                from: Some("review"),
                to: "draft",
                reason: "",
                stage: None,
                as_administrator: false,
            },
        )
        .await?;
    }
    if !super::reviews::enabled(tx, a, process).await? {
        return Ok(());
    }
    let Some(force) = in_force(tx, a, process).await? else {
        return Ok(());
    };
    let copy = db::one(
        tx,
        "SELECT snapshot,responsibilities,links \
         FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(auth::uuid(&force["id"])?)],
    )
    .await?;
    let current = snapshot(tx, a, process, true, p).await?;
    if current["document"] == copy["snapshot"]["document"]
        && responsibility_snapshot(tx, a, process).await? == copy["responsibilities"]
        && link_snapshot(tx, a, process).await? == copy["links"]
    {
        return Ok(());
    }
    super::restores::replace_content(tx, a, process, &current, &copy, p).await?;
    Ok(())
}

/// Without a workflow, a restored version is published at once (owner review
/// 2026-12-11) and the new version in force names the one it came from. A restorer
/// who may not publish leaves it in the single document, published at the next publish.
pub(super) async fn publish_restored(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    source: Uuid,
    p: &Protocol,
) -> Result<()> {
    if super::reviews::enabled(tx, a, process).await?
        || !(a.can("process.edit") && catalog::manages(tx, a, process).await?)
    {
        return Ok(());
    }
    let published = in_force(tx, a, process).await?;
    if !differs(tx, a, process, published.as_ref(), p).await? {
        return Ok(());
    }
    act(
        tx,
        a,
        process,
        "publish",
        &json!({"requestId":Uuid::new_v4(),"reason":""}),
        p,
        true,
    )
    .await?;
    db::execute(
        tx,
        "UPDATE process_versions SET restored_from=$3 \
         WHERE org_id=$1 AND process_id=$2 AND status='published'",
        &[id(a.org), id(process), id(source)],
    )
    .await?;
    Ok(())
}
/// An administrator removes a version from the history. The version in force and a
/// proposal stay; a version a public link shows stays too. The row is kept for the
/// audit trail.
pub(crate) async fn remove_version(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
) -> Result<Value> {
    catalog::process_access(tx, a, process, false).await?;
    if a.role == auth::Role::Member {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let row = db::one(
        tx,
        "SELECT number,status,published_at IS NOT NULL AS listed,removed_at IS NOT NULL AS removed,\
         EXISTS(SELECT 1 FROM process_public_shares s WHERE s.org_id=v.org_id \
         AND s.process_id=v.process_id AND s.version_id=v.id) AS shared \
         FROM process_versions v WHERE org_id=$1 AND process_id=$2 AND id=$3 FOR UPDATE",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    if row["removed"] == true || row["listed"] != true {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    if ["published", "review"].contains(&string(&row, "status")?) {
        return Err(Error::new(409, "VERSION_IN_FORCE"));
    }
    if row["shared"] == true {
        return Err(Error::new(409, "VERSION_SHARED"));
    }
    db::execute(
        tx,
        "UPDATE process_versions SET removed_at=now(),removed_by=$4 \
         WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version), id(a.user)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "process.version.removed",
        process,
        None,
        json!({"version":row["number"],"versionId":version.to_string()}),
    )
    .await?;
    Ok(json!({"ok":true}))
}
