//! Process-scoped grants add access without exposing the rest of a catalogue.
use super::public::{Level, access, may_delete, process_record};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, optional_id, text},
    modules::{
        authorization::public::{self as auth, Actor, Role, uuid},
        organization::public as organization,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

/// Gérer (catalogue owner, "manage" grant, administrators),
/// Modifier (category "edit", diagram share "edit") or Créer on one's own entry (catalogue
/// "create" or category "create"/"edit"), within the access role ceiling. Owning an entry
/// no longer gives Gérer.
fn writes(a: &Actor, row: &Value) -> bool {
    // An archived diagram is read only (owner review 2026-12-11).
    row["status"] != "archived"
        && (row["manageable"] == true || row["delegated"] == true || row["own"] == true)
        && a.can("process.edit")
}
/// Archiving needs the same right as the status change itself: checked before the
/// draft is dropped, so a refused archive changes nothing.
pub(crate) async fn require_archive(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<()> {
    allowed_status(tx, a, process, "archived").await.map(|_| ())
}
/// An entry created archived gets its empty diagram first, then its status.
pub(crate) async fn archive_new(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<()> {
    let status = allowed_status(tx, a, process, "archived").await?;
    db::execute(
        tx,
        "UPDATE processes SET status=$3 WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(process), text(&status)],
    )
    .await
    .map(|_| ())
}
/// Level of the actor on a process: "manage", "edit", "create" (own entry) or "view".
pub(crate) async fn level(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<&'static str> {
    let row = rights(tx, a, process, false).await?;
    Ok(if !a.can("process.edit") {
        if row["manageable"] == true && a.can("process.versions") {
            "manage"
        } else {
            "view"
        }
    } else if row["manageable"] == true {
        "manage"
    } else if row["delegated"] == true {
        "edit"
    } else if row["own"] == true {
        "create"
    } else {
        "view"
    })
}
/// The entry status a writer may set. With a circuit the
/// status follows the versions and only Gérer archives or restores; without one, Actif and
/// À revoir need Modifier, and archiving someone else's entry needs Gérer.
pub(crate) async fn allowed_status(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    wanted: &str,
) -> Result<String> {
    let row = db::one(
        tx,
        "SELECT p.status,p.owner_id AS \"ownerId\",\
         coalesce((SELECT k.workflow_id IS NOT NULL FROM category_validation k \
         WHERE k.org_id=p.org_id AND k.category_id=p.category_id),\
         v.default_workflow_id IS NOT NULL,false) AND EXISTS(SELECT 1 \
         FROM modeling_documents d \
         WHERE d.org_id=p.org_id AND d.id=p.id) AS circuit,\
         CASE WHEN EXISTS(SELECT 1 FROM process_versions x \
         WHERE x.org_id=p.org_id AND x.process_id=p.id \
         AND x.status='review') THEN 'review' WHEN EXISTS(SELECT 1 \
         FROM process_versions x \
         WHERE x.org_id=p.org_id AND x.process_id=p.id \
         AND x.status='published') THEN 'active' ELSE 'draft' END AS derived \
         FROM processes p \
         LEFT JOIN catalog_validation v ON v.org_id=p.org_id \
         AND v.catalog_id=p.catalog_id \
         WHERE p.org_id=$1 AND p.id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    let current = string(&row, "status")?.to_owned();
    if wanted == current {
        return Ok(current);
    }
    let level = level(tx, a, process).await?;
    let manage = level == "manage";
    let archiving = wanted == "archived" || current == "archived";
    // The circuit drives the status of a diagram; an entry without a diagram has no
    // version to publish and keeps the status its managers give it.
    if row["circuit"] == true {
        if !archiving {
            return Ok(current);
        }
        if !manage {
            return Err(Error::new(403, "PROCESS_STATUS_FORBIDDEN"));
        }
        return Ok(if wanted == "archived" {
            wanted.to_owned()
        } else {
            string(&row, "derived")?.to_owned()
        });
    }
    // Bringing an archived entry back is a management decision.
    if current == "archived" && !manage {
        return Err(Error::new(403, "PROCESS_STATUS_FORBIDDEN"));
    }
    let own = row["ownerId"] == a.user.to_string();
    if archiving && !own && !manage
        || ["active", "review"].contains(&wanted) && !(manage || level == "edit")
    {
        return Err(Error::new(403, "PROCESS_STATUS_FORBIDDEN"));
    }
    Ok(wanted.to_owned())
}
async fn rights(tx: &mut Tx, a: &Actor, process: Uuid, write: bool) -> Result<Value> {
    // Lock only the process; governance already holds the organization lock.
    let row = db::one(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push(
                "SELECT p.name,p.status,p.catalog_id AS \"catalogId\",p.owner_id AS \"ownerId\",\
                 scalengi_can_read_process(p.org_id,p.id,$3) AS readable,\
                 ($4::boolean OR c.owner_id=$3 \
                 OR EXISTS(SELECT 1 FROM catalog_permissions cp \
                 WHERE cp.org_id=p.org_id AND cp.catalog_id=c.id AND cp.permission='manage' \
                 AND (cp.user_id=$3 OR EXISTS(SELECT 1 FROM role_members rm \
                 WHERE rm.org_id=cp.org_id AND rm.user_id=$3 \
                 AND rm.role_id=cp.role_id)))) AS manageable,\
                 EXISTS(SELECT 1 FROM process_permissions pp \
                 WHERE pp.org_id=p.org_id AND pp.process_id=p.id AND pp.permission='edit' \
                 AND (pp.user_id=$3 OR EXISTS(SELECT 1 FROM role_members rm \
                 WHERE rm.org_id=pp.org_id AND rm.user_id=$3 AND rm.role_id=pp.role_id))) \
                 OR (p.category_id IS NOT NULL \
                 AND scalengi_category_right(p.org_id,p.category_id,$3)='edit') AS delegated,\
                 (p.owner_id=$3 AND (EXISTS(SELECT 1 FROM catalog_permissions cp \
                 WHERE cp.org_id=p.org_id AND cp.catalog_id=c.id \
                 AND cp.permission IN ('create_process','manage') AND (cp.user_id=$3 \
                 OR EXISTS(SELECT 1 FROM role_members rm \
                 WHERE rm.org_id=cp.org_id AND rm.user_id=$3 AND rm.role_id=cp.role_id))) \
                 OR (p.category_id IS NOT NULL \
                 AND scalengi_category_right(p.org_id,p.category_id,$3) IN ('create',\
                 'edit')))) AS own \
                 FROM processes p \
                 JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id \
                 WHERE p.org_id=$1 AND p.id=$2",
            )
            .push(match (write, tx.viewing()) {
                (true, _) => " FOR UPDATE OF p",
                (false, false) => " FOR SHARE OF p",
                // A preview reads one snapshot and may not lock (ADR 0054).
                (false, true) => "",
            }),
        &[
            id(a.org),
            id(process),
            id(a.user),
            Param::Bool(a.role != Role::Member),
        ],
    )
    .await?;
    if row["readable"] != true || !a.can("process.read") {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(row)
}
pub(crate) async fn process_access(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    write: bool,
) -> Result<(String, bool)> {
    let row = rights(tx, a, process, write).await?;
    // A process grant never exceeds the access role (ADR 0032, D4).
    let editable = writes(a, &row);
    if write && !editable {
        return Err(Error::new(403, "MODELING_READ_ONLY"));
    }
    Ok((string(&row, "name")?.to_owned(), editable))
}
/// Management of a process (sharing, versions, validation) requires both the resource
/// right and the role permission naming that action.
pub(crate) async fn manage(tx: &mut Tx, a: &Actor, process: Uuid, permission: &str) -> Result<()> {
    a.require(permission)?;
    if rights(tx, a, process, false).await?["manageable"] != true {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(())
}
fn palette(keys: &Value, p: &Protocol) -> Result<Vec<String>> {
    let keys = keys.as_array().ok_or_else(Error::internal)?;
    let available = p.metadata["libraries"]
        .as_array()
        .ok_or_else(Error::internal)?;
    Ok(available
        .iter()
        .filter_map(|l| l["id"].as_str())
        .filter(|id| {
            keys.is_empty()
                || keys.iter().any(|k| {
                    p.metadata["catalogLibraryFamilies"][k.as_str().unwrap_or("")]
                        .as_array()
                        .is_some_and(|ids| ids.iter().any(|v| v == id))
                })
        })
        .map(str::to_owned)
        .collect())
}
pub(crate) async fn process_context(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    p: &Protocol,
) -> Result<Value> {
    let permissions = rights(tx, a, process, false).await?;
    let catalog = access(tx, a, uuid(&permissions["catalogId"])?, Level::View).await?;
    let process = process_record(tx, a, process).await?;
    let ids = palette(&catalog["libraryKeys"], p)?;
    let guidance = organization::modeling_guidance(tx, a).await?;
    // Same rule as the DELETE handler, so the diagram record shows "Delete" only when allowed.
    let allowed = may_delete(
        a,
        uuid(&permissions["ownerId"])?,
        catalog["permission"].as_str().and_then(Level::parse),
        writes(a, &permissions),
    );
    // Saved versions keep the entry; the UI says so instead of failing later.
    let versions = super::public::version_count(tx, a, uuid(&process["id"])?).await?;
    let deletable = allowed && versions == 0;
    let responsibility = organization::responsibility_mode(tx, a).await?;
    Ok(
        json!({"modelingGuidance":guidance,"responsibilityMode":responsibility["mode"],"process":process,"catalog":catalog,"editable":writes(a, &permissions),"manageable":permissions["manageable"]==true && a.can("process.share"),"deletable":deletable,"deleteBlocked":if allowed && versions > 0 { json!("versions") } else { Value::Null },"versionCount":versions,"paletteLibraryIds":ids}),
    )
}
pub(crate) async fn process_directory(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    manage(tx, a, process, "process.share").await?;
    organization::directory(tx, a).await
}
pub(crate) async fn process_permissions(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    manage(tx, a, process, "process.share").await?;
    let mut grants = db::rows(
        tx,
        "SELECT id,user_id AS \"userId\",role_id AS \"roleId\",permission \
         FROM process_permissions \
         WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    let users = grants
        .iter()
        .filter(|g| !g["userId"].is_null())
        .map(|g| uuid(&g["userId"]))
        .collect::<Result<Vec<_>>>()?;
    let roles = grants
        .iter()
        .filter(|g| !g["roleId"].is_null())
        .map(|g| uuid(&g["roleId"]))
        .collect::<Result<Vec<_>>>()?;
    let labels = organization::labels(tx, a, users, roles).await?;
    for grant in &mut grants {
        let key = grant["userId"]
            .as_str()
            .or(grant["roleId"].as_str())
            .unwrap_or("");
        grant["label"] = labels.get(key).cloned().unwrap_or(json!(""));
    }
    grants.sort_by(|a, b| a["label"].as_str().cmp(&b["label"].as_str()));
    // An owner who lost every right keeps the entry
    // but no longer reads it; the people who share it see so.
    let owner = db::one(
        tx,
        "SELECT p.owner_id AS id,\
         scalengi_can_read_process(p.org_id,p.id,p.owner_id) AS \"canRead\" \
         FROM processes p \
         WHERE p.org_id=$1 AND p.id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    let owner = match owner["id"]
        .as_str()
        .map(|_| uuid(&owner["id"]))
        .transpose()?
    {
        Some(user) => {
            let labels = organization::labels(tx, a, vec![user], vec![]).await?;
            labels
                .get(&user.to_string())
                .map(|label| json!({"id":user,"label":label,"canRead":owner["canRead"] == true}))
        }
        None => None,
    };
    Ok(json!({"permissions":grants,"owner":owner}))
}
pub(crate) async fn process_grant(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    target: Option<Uuid>,
    v: Option<&Value>,
) -> Result<Value> {
    manage(tx, a, process, "process.share").await?;
    if let Some(v) = v {
        let conflict = if !v["userId"].is_null() {
            "(org_id,process_id,user_id) WHERE user_id IS NOT NULL"
        } else {
            "(org_id,process_id,role_id) WHERE role_id IS NOT NULL"
        };
        db::execute(
            tx,
            crate::infrastructure::database::Statement::new("")
                .push(
                    "INSERT INTO process_permissions(org_id,process_id,id,user_id,role_id,\
                     permission) \
                     VALUES($1,$2,$3,$4,$5,$6) \
                     ON CONFLICT ",
                )
                .push(conflict)
                .push(" DO UPDATE SET permission=excluded.permission"),
            &[
                id(a.org),
                id(process),
                id(Uuid::new_v4()),
                optional_id(&v["userId"])?,
                optional_id(&v["roleId"])?,
                text(string(v, "permission")?),
            ],
        )
        .await?;
        let subject = if v["userId"].is_null() {
            &v["roleId"]
        } else {
            &v["userId"]
        };
        let subject = auth::audit_name(tx, a, subject).await?;
        auth::audit_detail(
            tx,
            a,
            "process.permission.saved",
            process,
            None,
            json!({"subject":subject,"level":v["permission"]}),
        )
        .await?;
    } else {
        let gone = db::one(
            tx,
            "DELETE FROM process_permissions \
             WHERE org_id=$1 AND process_id=$2 AND id=$3 \
             RETURNING coalesce(user_id,role_id) AS subject,permission",
            &[
                id(a.org),
                id(process),
                id(target.ok_or_else(Error::invalid)?),
            ],
        )
        .await?;
        let subject = auth::audit_name(tx, a, &gone["subject"]).await?;
        auth::audit_detail(
            tx,
            a,
            "process.permission.removed",
            process,
            None,
            json!({"subject":subject,"level":gone["permission"]}),
        )
        .await?;
    }
    Ok(json!({"ok":true}))
}
/// A catalogue change never invalidates existing shapes. Only additions/type changes are restricted.
pub(crate) async fn validate_creation(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    before: &Value,
    after: &Value,
    p: &Protocol,
) -> Result<()> {
    let catalog = db::one(
        tx,
        "SELECT c.library_keys AS keys \
         FROM catalogs c \
         JOIN processes p ON p.org_id=c.org_id AND p.catalog_id=c.id \
         WHERE p.org_id=$1 AND p.id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    let allowed = palette(&catalog["keys"], p)?;
    let old: HashMap<_, _> = before["nodes"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .filter_map(|n| Some((n["id"].as_str()?, n["shapeId"].as_str()?)))
        .collect();
    for node in after["nodes"].as_array().ok_or_else(Error::invalid)? {
        let shape = string(node, "shapeId")?;
        if old.get(string(node, "id")?).copied() == Some(shape) {
            continue;
        }
        if !shape
            .split_once(':')
            .is_some_and(|(family, _)| allowed.iter().any(|id| id == family))
        {
            return Err(Error::new(403, "MODELING_LIBRARY_DISABLED"));
        }
    }
    Ok(())
}
pub(crate) async fn import_receipt(
    tx: &mut Tx,
    a: &Actor,
    catalog: Uuid,
    request: Uuid,
    fingerprint: &str,
) -> Result<Option<Uuid>> {
    // Each created entry checks its own category; reading the catalogue suffices.
    access(tx, a, catalog, Level::View).await?;
    let row = db::rows(
        tx,
        "SELECT process_id,fingerprint \
         FROM process_imports \
         WHERE org_id=$1 AND actor_id=$2 AND request_id=$3",
        &[id(a.org), id(a.user), id(request)],
    )
    .await?
    .into_iter()
    .next();
    if let Some(row) = row {
        if row["fingerprint"] != fingerprint {
            return Err(Error::new(409, "IMPORT_ID_REUSED"));
        }
        let id = uuid(&row["process_id"])?;
        process_access(tx, a, id, false).await?;
        // A retry answers the import that was already done and audited.
        auth::audit_unchanged(tx).await?;
        Ok(Some(id))
    } else {
        Ok(None)
    }
}
pub(crate) async fn record_import(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    request: Uuid,
    fingerprint: &str,
) -> Result<()> {
    db::execute(
        tx,
        "INSERT INTO process_imports(org_id,actor_id,request_id,process_id,fingerprint) \
         VALUES($1,$2,$3,$4,$5)",
        &[
            id(a.org),
            id(a.user),
            id(request),
            id(process),
            text(fingerprint),
        ],
    )
    .await?;
    auth::audit(tx, a, "process.imported", process).await
}

/// Management right on the process resource (catalog owner or manager, administrator),
/// before any access role ceiling: callers add the permission of their own action.
pub(crate) async fn manages(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<bool> {
    Ok(rights(tx, a, process, false).await?["manageable"] == true)
}
/// Feedback moderation follows the existing process-management policy.
#[cfg(feature = "feedback")]
pub(crate) async fn feedback_permissions(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<bool> {
    manages(tx, a, process).await
}
