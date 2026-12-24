//! Preview and atomically restore an immutable copy, preserving the displaced working document.
use super::public::{self as documents, VersionRestoreInput};
use crate::{
    domain::modeling,
    error::{Error, Result},
    infrastructure::database::{self as db, Tx, id, json as param_json, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
    },
    protocol::Protocol,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;
async fn source(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    p: &Protocol,
) -> Result<Value> {
    catalog::process_access(tx, a, process, false).await?;
    let row = db::one(
        tx,
        "SELECT snapshot,metadata,responsibilities,links \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3 AND removed_at IS NULL",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    if !p.accepts_document_package(&row["snapshot"]["packageVersion"])
        || !p.declares_shapes(&row["snapshot"]["libraries"], &row["snapshot"]["document"])
    {
        return Err(Error::new(409, "MODELING_VERSION_INCOMPATIBLE"));
    }
    modeling::validate(&row["snapshot"]["document"], p)?;
    Ok(row)
}
async fn preview(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    copy: &Value,
    p: &Protocol,
) -> Result<Value> {
    let current = documents::snapshot(tx, a, process, false, p).await?;
    let record = catalog::process_record(tx, a, process).await?;
    let responsibility_revision = documents::responsibility_revision(tx, a, process).await?;
    let link_revision = documents::link_revision(tx, a, process).await?;
    let before = elements(&current["document"])?;
    let after = elements(&copy["snapshot"]["document"])?;
    let added = after.keys().filter(|id| !before.contains_key(*id)).count();
    let removed = before.keys().filter(|id| !after.contains_key(*id)).count();
    let changed = after
        .iter()
        .filter(|(id, element)| before.get(*id).is_some_and(|old| *old != **element))
        .count();
    // The status follows the publication: a restore into the draft leaves it as it is.
    let mut metadata = ["name", "description", "categoryId"]
        .into_iter()
        .filter(|k| record[*k] != copy["metadata"][*k])
        .collect::<Vec<_>>();
    if let (Some(content), Some(texts)) = (&a.content, copy["metadata"].get("translations"))
        && crate::domain::translations::offered(content, texts)
            != crate::domain::translations::offered(content, &record["translations"])
    {
        metadata.push("translations");
    }
    let mut issues = Vec::new();
    if !documents::restoration_subjects_available(tx, a, &copy["responsibilities"]).await? {
        issues.push("RESPONSIBILITY_SUBJECT_UNAVAILABLE")
    }
    let restored = documents::restorable_links(tx, a, &copy["links"]).await?;
    if documents::unreachable_new_links(tx, a, process, &restored).await? > 0 {
        issues.push("LINK_TARGET_UNAVAILABLE")
    }
    // What a restore changes, not what the copy holds.
    let key = |r: &Value| {
        format!(
            "{}|{}|{}|{}",
            r["elementId"].as_str().unwrap_or(""),
            r["type"].as_str().unwrap_or(""),
            r["subjectType"].as_str().unwrap_or(""),
            r["subjectId"].as_str().unwrap_or("")
        )
    };
    let held = documents::responsibility_snapshot(tx, a, process)
        .await?
        .as_array()
        .into_iter()
        .flatten()
        .map(key)
        .collect::<HashSet<_>>();
    let wanted = copy["responsibilities"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .map(key)
        .collect::<HashSet<_>>();
    let responsibilities = held.symmetric_difference(&wanted).count();
    let links = documents::changed_links(tx, a, process, &restored).await?;
    if !catalog::restore_category_available(
        tx,
        a,
        auth::uuid(&record["catalogId"])?,
        &copy["metadata"]["categoryId"],
    )
    .await?
    {
        issues.push("CATEGORY_UNAVAILABLE")
    }
    let count = db::one(
        tx,
        "SELECT count(*)::int AS n \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    if count["n"].as_u64().unwrap_or(1000) >= 1000 {
        issues.push("CAPACITY_REACHED")
    }
    Ok(
        json!({"documentRevision":current["revision"],"processVersion":record["version"],"responsibilityRevision":responsibility_revision,"linkRevision":link_revision,"editable":current["editable"] == true && a.can("process.versions"),"changes":{"added":added,"removed":removed,"changed":changed,"responsibilities":responsibilities,"links":links,"metadata":metadata},"issues":issues}),
    )
}
fn elements(document: &Value) -> Result<HashMap<&str, &Value>> {
    Ok(document["nodes"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .chain(document["edges"].as_array().ok_or_else(Error::internal)?)
        .filter_map(|e| e["id"].as_str().map(|id| (id, e)))
        .collect())
}
pub(crate) async fn restore_preview(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    p: &Protocol,
) -> Result<Value> {
    super::reviews::history_access(tx, a, process, None).await?;
    let copy = source(tx, a, process, version, p).await?;
    preview(tx, a, process, &copy, p).await
}
pub(crate) async fn restore_version(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    input: &VersionRestoreInput,
    p: &Protocol,
) -> Result<Value> {
    catalog::process_access(tx, a, process, true).await?;
    let request = input.request_id;
    let hash = documents::fingerprint(&json!({"actor":a.user,"version":version,"input":input}))?;
    let previous = db::rows(
        tx,
        "SELECT fingerprint,result \
         FROM process_version_restores \
         WHERE org_id=$1 AND process_id=$2 AND request_id=$3",
        &[id(a.org), id(process), id(request)],
    )
    .await?;
    if let Some(row) = previous.first() {
        if row["fingerprint"] != hash {
            return Err(Error::new(409, "RESTORE_REQUEST_REUSED"));
        }
        return Ok(row["result"].clone());
    }
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err(Error::invalid());
    }
    let copy = source(tx, a, process, version, p).await?;
    let inspected = preview(tx, a, process, &copy, p).await?;
    for (key, seen) in [
        ("documentRevision", input.document_revision),
        ("processVersion", input.process_version),
        ("responsibilityRevision", input.responsibility_revision),
        ("linkRevision", input.link_revision),
    ] {
        if inspected[key] != seen.get() {
            return Err(Error::new(409, "RESTORE_CONFLICT"));
        }
    }
    if let Some(issue) = inspected["issues"]
        .as_array()
        .and_then(|i| i.first())
        .and_then(Value::as_str)
    {
        return Err(Error::new(
            409,
            match issue {
                "RESPONSIBILITY_SUBJECT_UNAVAILABLE" => "RESPONSIBILITY_SUBJECT_UNAVAILABLE",
                "LINK_TARGET_UNAVAILABLE" => "LINK_TARGET_UNAVAILABLE",
                "CATEGORY_UNAVAILABLE" => "CATEGORY_UNAVAILABLE",
                _ => "CAPACITY_REACHED",
            },
        ));
    }
    let current = documents::snapshot(tx, a, process, true, p).await?;
    let backup = documents::capture_backup(tx, a, process, &input.backup(), p).await?;
    let rev = replace_content(tx, a, process, &current, &copy, p).await?;
    let record = catalog::process_record(tx, a, process).await?;
    let mut metadata = json!({"name":copy["metadata"]["name"],"description":copy["metadata"]["description"],"status":record["status"],"categoryId":copy["metadata"]["categoryId"],"version":record["version"]});
    // A copy older than the translations says nothing about them: the current ones stay.
    if let (Some(content), Some(texts)) = (&a.content, copy["metadata"].get("translations")) {
        metadata["translations"] = crate::domain::translations::offered(content, texts);
    }
    catalog::process(
        tx,
        a,
        auth::uuid(&record["catalogId"])?,
        Some(process),
        Some(&metadata),
    )
    .await?;
    let result = json!({"documentRevision":rev+2,"processVersion":record["version"].as_u64().ok_or_else(Error::internal)?+1,"responsibilityRevision":documents::responsibility_revision(tx,a,process).await?,"linkRevision":documents::link_revision(tx,a,process).await?,"backupVersionId":backup["id"]});
    db::execute(
        tx,
        "INSERT INTO process_version_restores(org_id,process_id,request_id,version_id,\
         backup_version_id,actor_id,fingerprint,reason,result) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        &[
            id(a.org),
            id(process),
            id(request),
            id(version),
            id(auth::uuid(&backup["id"])?),
            id(a.user),
            text(hash),
            text(reason),
            param_json(&result),
        ],
    )
    .await?;
    let number = db::one(
        tx,
        "SELECT number FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    super::versions::publish_restored(tx, a, process, version, p).await?;
    auth::audit_detail(
        tx,
        a,
        "process.version.restored",
        process,
        None,
        json!({"reason":reason,"version":number["number"],"versionId":version.to_string(),"backupVersionId":backup["id"]}),
    )
    .await?;
    Ok(result)
}

/// Check a retry before requiring an unexpired editing session or releasing any lease.
pub(crate) async fn restoration_receipt(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    input: &VersionRestoreInput,
) -> Result<Option<Value>> {
    let previous = db::rows(
        tx,
        "SELECT fingerprint,result \
         FROM process_version_restores \
         WHERE org_id=$1 AND process_id=$2 AND request_id=$3",
        &[id(a.org), id(process), id(input.request_id)],
    )
    .await?;
    let Some(row) = previous.first() else {
        return Ok(None);
    };
    catalog::process_access(tx, a, process, true).await?;
    if row["fingerprint"]
        != documents::fingerprint(&json!({"actor":a.user,"version":version,"input":input}))?
    {
        return Err(Error::new(409, "RESTORE_REQUEST_REUSED"));
    }
    // A retry answers the restoration that was already done and audited.
    auth::audit_unchanged(tx).await?;
    Ok(Some(row["result"].clone()))
}

/// Replace the document, its responsibilities and its links by those of a saved copy.
/// Returns the revision before the change; the document ends two revisions later.
pub(super) async fn replace_content(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    current: &Value,
    copy: &Value,
    p: &Protocol,
) -> Result<u64> {
    // Ordinary native mutations preserve protocol compatibility, element order and peer replay.
    let rev = current["revision"].as_u64().ok_or_else(Error::internal)?;
    let mut removals = Vec::new();
    for (kind, key) in [("edge", "edges"), ("node", "nodes")] {
        for e in current["document"][key]
            .as_array()
            .ok_or_else(Error::internal)?
        {
            removals.push(json!({"type":"remove","kind":kind,"element":e}))
        }
    }
    if removals.is_empty() {
        removals.push(json!({"type":"title","before":current["document"]["title"],"after":current["document"]["title"]}))
    }
    let remove = json!({"protocolVersion":1,"id":Uuid::new_v4(),"documentId":process,"baseRevision":rev,"mutations":removals});
    documents::persist(tx, a, process, current, &remove, p).await?;
    let empty = documents::snapshot(tx, a, process, true, p).await?;
    let mut additions = Vec::new();
    for (kind, key) in [("node", "nodes"), ("edge", "edges")] {
        for e in copy["snapshot"]["document"][key]
            .as_array()
            .ok_or_else(Error::internal)?
        {
            additions.push(json!({"type":"add","kind":kind,"element":e}))
        }
    }
    additions.push(json!({"type":"title","before":empty["document"]["title"],"after":copy["snapshot"]["document"]["title"]}));
    let add = json!({"protocolVersion":1,"id":Uuid::new_v4(),"documentId":process,"baseRevision":rev+1,"mutations":additions});
    documents::persist(tx, a, process, &empty, &add, p).await?;
    documents::restore_responsibilities(tx, a, process, &copy["responsibilities"]).await?;
    documents::restore_links(tx, a, process, &copy["links"]).await?;
    Ok(rev)
}
