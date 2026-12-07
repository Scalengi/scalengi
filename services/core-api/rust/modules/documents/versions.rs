//! Immutable process copies with a separately versioned approval/publication lifecycle.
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

const SUMMARY: &str = "id,number,status,state_version AS \"stateVersion\",document_revision AS \"documentRevision\",process_version AS \"processVersion\",responsibility_revision AS \"responsibilityRevision\",link_revision AS \"linkRevision\",metadata->>'name' AS name,created_by AS \"createdBy\",created_at AS \"createdAt\",updated_at AS \"updatedAt\"";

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
) -> Result<bool> {
    let (metadata, revision, responsibilities) = heads(tx, a, process).await?;
    Ok(
        with_outdated(copy.clone(), &metadata, &revision, &responsibilities)["outdated"] == true
            || copy["linkRevision"] != link_revision(tx, a, process).await?,
    )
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
pub(crate) async fn versions(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    q: &Value,
    p: &Protocol,
) -> Result<Value> {
    // A designated validator without writing rights lists only the versions waiting for
    // their decision.
    let only = match super::reviews::history_access(tx, a, process, None).await {
        Ok(()) => None,
        Err(e) if e.kind == crate::error::Kind::Forbidden => {
            let pending = super::reviews::pending_for(tx, a, process).await?;
            if pending.is_empty() {
                return Err(e);
            }
            Some(pending)
        }
        Err(e) => return Err(e),
    };
    let context = catalog::process_context(tx, a, process, p).await?;
    // Validation settings follow `process.versions`, not the sharing ceiling of the context.
    let manageable = a.can("process.versions") && catalog::manages(tx, a, process).await?;
    let (metadata, revision, responsibilities_revision) = heads(tx, a, process).await?;
    let search = string(q, "search")?;
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    let params = [
        id(a.org),
        id(process),
        text(search),
        Param::Bool(only.is_some()),
        Param::Ids(only.clone().unwrap_or_default()),
        Param::Int(limit),
        Param::Int((page - 1) * limit),
    ];
    let rows = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push("SELECT ")
            .push(SUMMARY)
            .push(
                " \
                 FROM process_versions \
                 WHERE org_id=$1 AND process_id=$2 \
                 AND strpos(lower(metadata->>'name'),lower($3))>0 \
                 AND (NOT $4 OR id=ANY($5::uuid[])) \
                 ORDER BY number DESC \
                 LIMIT $6 \
                 OFFSET $7",
            ),
        &params,
    )
    .await?;
    let count = db::one(
        tx,
        "SELECT count(*)::int AS total \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 \
         AND strpos(lower(metadata->>'name'),lower($3))>0 \
         AND (NOT $4 OR id=ANY($5::uuid[]))",
        &params[..5],
    )
    .await?;
    let links_revision = link_revision(tx, a, process).await?;
    let published = db::rows(
        tx,
        "SELECT id \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND status='published'",
        &params[..2],
    )
    .await?;
    Ok(
        json!({"versions":rows.into_iter().map(|r|{let mut row=with_outdated(r,&metadata,&revision,&responsibilities_revision);if row["linkRevision"]!=links_revision{row["outdated"]=json!(true);}row}).collect::<Vec<_>>(),"total":count["total"],"page":page,"limit":limit,"editable":context["editable"] == true && a.can("process.versions"),"manageable":manageable,"processVersion":metadata,"documentRevision":revision,"responsibilityRevision":responsibilities_revision,"linkRevision":links_revision,"publishedVersionId":published.first().map(|r|r["id"].clone()).unwrap_or(Value::Null)}),
    )
}
pub(crate) async fn version(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    p: &Protocol,
) -> Result<Value> {
    super::reviews::history_access(tx, a, process, Some(version)).await?;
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
    auth::audit_detail(tx, a, &code, process, None, detail).await
}
pub(crate) async fn capture_version(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    input: &Value,
    p: &Protocol,
) -> Result<Value> {
    capture(tx, a, process, input, p, false).await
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
    db::execute(
        tx,
        "UPDATE process_versions \
         SET status=$4,state_version=state_version+1,updated_at=now() \
         WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version), text(transition.to)],
    )
    .await?;
    event(tx, a, process, version, state + 1, &transition).await
}
pub(crate) async fn transition_version(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    input: &Value,
    _p: &Protocol,
) -> Result<Value> {
    let action = string(input, "action")?;
    let circuit = super::reviews::enabled(tx, a, process).await?;
    // A designated validator decides whatever their access role; submitting needs
    // the versions permission and write access; publication and archiving stay with Gérer.
    match action {
        "approve" | "reject" => super::reviews::authorize(tx, a, process, version).await?,
        // Gérer takes a version out of review, back to draft.
        "submit" => {
            if !a.can("process.versions") {
                return Err(Error::new(403, "FORBIDDEN"));
            }
            catalog::process_access(tx, a, process, true).await?;
        }
        _ => catalog::manage_process(tx, a, process, "process.versions").await?,
    }
    let row = summary(tx, a, process, version).await?;
    if row["stateVersion"] != input["stateVersion"] {
        return Err(Error::new(409, "VERSION_STATE_CONFLICT"));
    }
    let from = string(&row, "status")?;
    let mut status = match (action, from) {
        ("submit", "draft") if circuit => "review",
        ("approve", "review") => "approved",
        ("reject", "review") | ("withdraw", "review") => "draft",
        // Without a circuit a manager publishes a dated copy; with one, only the last
        // approval publishes, and Gérer may republish an earlier version.
        ("publish", "draft" | "approved") if !circuit => "published",
        ("publish", "approved" | "archived") => "published",
        ("archive", s) if s != "archived" => "archived",
        _ => return Err(Error::new(409, "VERSION_TRANSITION_INVALID")),
    };
    let reason = string(input, "reason")?;
    // Refinements are also enforced in Rust: exported JSON Schema cannot encode all Zod predicates.
    if ["reject", "archive"].contains(&action) && reason.trim().is_empty() {
        return Err(Error::invalid());
    }
    // The review is about a frozen copy; only the submission compares with the work.
    if action == "submit" {
        let (metadata, revision, responsibilities_revision) = heads(tx, a, process).await?;
        if with_outdated(
            row.clone(),
            &metadata,
            &revision,
            &responsibilities_revision,
        )["outdated"]
            == true
            || row["linkRevision"] != link_revision(tx, a, process).await?
        {
            return Err(Error::new(409, "VERSION_OUTDATED"));
        }
        // One version in review at a time: the new submission replaces the previous one.
        let waiting = db::rows(
            tx,
            db::Statement::new("").push("SELECT ").push(SUMMARY).push(
                " \
                 FROM process_versions \
                 WHERE org_id=$1 AND process_id=$2 AND status='review' AND id<>$3",
            ),
            &[id(a.org), id(process), id(version)],
        )
        .await?;
        for previous in &waiting {
            change(
                tx,
                a,
                process,
                auth::uuid(&previous["id"])?,
                previous,
                Transition {
                    action: "supersede",
                    from: Some("review"),
                    to: "draft",
                    // Stored in English; the versions panel shows it in the reader's language.
                    reason: &format!("Superseded by version {}", row["number"]),
                    stage: None,
                },
            )
            .await?;
        }
        super::reviews::start(tx, a, process, version).await?;
    }
    let mut automatic = false;
    let mut stage = None;
    if ["approve", "reject"].contains(&action) {
        stage = super::reviews::stage_of(tx, a, process, version).await?;
        let last = super::reviews::decide(tx, a, process, version, action, reason).await?;
        if action == "approve" && !last {
            status = "review";
        }
        // A frozen circuit publishes on its last approval, even if switched off since.
        automatic = action == "approve" && last;
    }
    if action == "publish" {
        supersede_published(tx, a, process, version, &row).await?;
    }
    change(
        tx,
        a,
        process,
        version,
        &row,
        Transition {
            action,
            from: Some(from),
            to: status,
            reason,
            stage,
        },
    )
    .await?;
    if automatic {
        // The last approval publishes.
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
                reason: "Publication automatique après le dernier accord",
                stage: None,
            },
        )
        .await?;
    }
    // The validators of the step now open, the author once it is decided.
    if action == "submit" || (action == "approve" && status == "review") {
        super::reviews::notify_step(tx, a, process, version).await?;
    }
    if action == "reject" {
        super::reviews::notify_authors(tx, a, process, version, "review.rejected", reason).await?;
    }
    if action == "publish" || automatic {
        super::reviews::notify_authors(tx, a, process, version, "review.published", "").await?;
    }
    if circuit {
        sync_status(tx, a, process).await?;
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
