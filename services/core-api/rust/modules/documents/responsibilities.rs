//! Organization-scoped business assignments, separate from native diagram properties.
use super::reading::{Reading, reading};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
        organization::public as org,
    },
    protocol::string,
};
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) async fn responsibility_revision(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
) -> Result<Value> {
    let rows = db::rows(
        tx,
        "SELECT revision \
         FROM modeling_responsibility_heads \
         WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(rows
        .first()
        .map(|r| r["revision"].clone())
        .unwrap_or(json!(0)))
}
async fn labelled(tx: &mut Tx, a: &Actor, mut rows: Vec<Value>) -> Result<Vec<Value>> {
    let mut users = Vec::new();
    let mut roles = Vec::new();
    for row in &rows {
        let subject = auth::uuid(&row["subjectId"])?;
        if row["subjectType"] == "user" {
            users.push(subject)
        } else {
            roles.push(subject)
        }
    }
    let aliases = org::role_aliases(tx, a, roles.clone()).await?;
    let labels = org::labels(tx, a, users, roles).await?;
    for row in &mut rows {
        let subject = string(row, "subjectId")?.to_owned();
        row["label"] = labels.get(&subject).cloned().ok_or_else(Error::internal)?;
        if let Some(alias) = aliases.get(&subject) {
            row["alias"] = alias.clone();
        }
    }
    Ok(rows)
}
const COLUMNS: &str = "r.element_id AS \"elementId\",r.responsibility_type AS type,r.subject_type AS \"subjectType\",r.subject_id AS \"subjectId\"";
pub(crate) async fn responsibility_matrix(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    catalog::process_access(tx, a, process, false).await?;
    // A reader of the published version reads its frozen matrix.
    if let Reading::Copy(copy) = reading(tx, a, process).await? {
        return Ok(super::reading::copy_matrix(&copy));
    }
    // One statement pairs the native head and assignments, even during a concurrent canvas commit.
    let mut result = db::one(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push(
                "SELECT COALESCE((SELECT revision FROM modeling_documents \
                 WHERE org_id=$1 AND id=$2),0) AS \"documentRevision\",\
                 COALESCE((SELECT revision FROM modeling_responsibility_heads \
                 WHERE org_id=$1 AND process_id=$2),0) AS revision,\
                 COALESCE((SELECT jsonb_agg(to_jsonb(items)) FROM (SELECT ",
            )
            .push(COLUMNS)
            .push(
                ",NULL::text AS \"inheritedFrom\" \
                 FROM modeling_responsibilities r \
                 WHERE org_id=$1 AND process_id=$2 \
                 ORDER BY element_id,responsibility_type,subject_type,\
                 subject_id) items),'[]'::jsonb) AS assignments",
            ),
        &[id(a.org), id(process)],
    )
    .await?;
    let rows = result["assignments"]
        .as_array()
        .ok_or_else(Error::internal)?
        .clone();
    result["assignments"] = json!(labelled(tx, a, rows).await?);
    Ok(result)
}
pub(crate) async fn responsibility_snapshot(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
) -> Result<Value> {
    let rows = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push("SELECT ")
            .push(COLUMNS)
            .push(
                ",NULL::text AS \"inheritedFrom\" \
                 FROM modeling_responsibilities r \
                 WHERE org_id=$1 AND process_id=$2 \
                 ORDER BY element_id,responsibility_type,subject_type,subject_id",
            ),
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(json!(labelled(tx, a, rows).await?))
}
pub(crate) async fn responsibility_subjects(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
) -> Result<Value> {
    // The people and functions to choose from are for the diagram's editors.
    if !catalog::process_access(tx, a, process, false).await?.1 {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    // Only the subject types the organization's responsibility mode offers.
    let (users, roles) = org::responsibility_subject_types(tx, a).await?;
    let mut directory = org::directory(tx, a).await?;
    if !users {
        directory["members"] = json!([]);
    }
    directory["roles"] = if roles {
        json!(org::roles_with_aliases(tx, a).await?)
    } else {
        json!([])
    };
    Ok(directory)
}
pub(crate) async fn responsibilities(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    element: &str,
) -> Result<Value> {
    let (_, editable) = catalog::process_access(tx, a, process, false).await?;
    if let Reading::Copy(copy) = reading(tx, a, process).await? {
        return super::reading::copy_responsibilities(&copy, element);
    }
    db::one(
        tx,
        "SELECT id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    let direct = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push("SELECT ")
            .push(COLUMNS)
            .push(
                ",NULL::text AS \"inheritedFrom\" \
                 FROM modeling_responsibilities r \
                 WHERE org_id=$1 AND process_id=$2 AND element_id=$3 \
                 ORDER BY responsibility_type,subject_type,subject_id",
            ),
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    // Parent IDs belong to validated native documents. The visited path also bounds corrupt legacy cycles.
    let mut inherited = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push(
                "WITH RECURSIVE ancestors AS (SELECT e.id,e.parent_id,e.label,\
                 ARRAY[e.id] AS path,0 AS depth FROM modeling_elements e \
                 WHERE e.org_id=$1 AND e.document_id=$2 AND e.id=$3 \
                 UNION ALL SELECT p.id,p.parent_id,p.label,c.path||p.id,c.depth+1 \
                 FROM ancestors c JOIN modeling_elements p ON p.org_id=$1 AND p.document_id=$2 \
                 AND p.id=c.parent_id WHERE NOT p.id=ANY(c.path)) \
                 SELECT ",
            )
            .push(COLUMNS)
            .push(
                ",a.label AS \"inheritedFrom\" \
                 FROM ancestors a \
                 JOIN modeling_responsibilities r ON r.org_id=$1 AND r.process_id=$2 \
                 AND r.element_id=a.id \
                 WHERE a.depth>0 \
                 ORDER BY a.depth,r.responsibility_type,r.subject_type,r.subject_id \
                 LIMIT 513",
            ),
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    let truncated = inherited.len() > 512;
    inherited.truncate(512);
    Ok(
        json!({"revision":responsibility_revision(tx,a,process).await?,"editable":editable,"direct":labelled(tx,a,direct).await?,"inherited":labelled(tx,a,inherited).await?,"truncated":truncated}),
    )
}
pub(crate) async fn save_responsibilities(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    element: &str,
    input: &Value,
) -> Result<Value> {
    catalog::process_access(tx, a, process, true).await?;
    db::one(
        tx,
        "SELECT id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    if responsibility_revision(tx, a, process).await? != input["revision"] {
        return Err(Error::new(409, "RESPONSIBILITY_CONFLICT"));
    }
    let assignments = input["assignments"].as_array().ok_or_else(Error::invalid)?;
    // A subject type turned off by the responsibility mode accepts no new
    // assignment. Those already held by this element are kept: nothing is lost.
    let (allow_users, allow_roles) = org::responsibility_subject_types(tx, a).await?;
    if !(allow_users && allow_roles) {
        let held = db::rows(
            tx,
            "SELECT responsibility_type AS type,subject_type AS \"subjectType\",\
             subject_id::text AS \"subjectId\" \
             FROM modeling_responsibilities \
             WHERE org_id=$1 AND process_id=$2 AND element_id=$3",
            &[id(a.org), id(process), text(element)],
        )
        .await?;
        let held = held
            .iter()
            .map(|r| {
                (
                    r["type"].clone(),
                    r["subjectType"].clone(),
                    r["subjectId"].clone(),
                )
            })
            .collect::<Vec<_>>();
        for entry in assignments {
            let allowed = match entry["subjectType"].as_str() {
                Some("user") => allow_users,
                _ => allow_roles,
            };
            let kept = held.iter().any(|(t, k, s)| {
                *t == entry["type"] && *k == entry["subjectType"] && *s == entry["subjectId"]
            });
            if !allowed && !kept {
                return Err(Error::new(409, "RESPONSIBILITY_SUBJECT_TYPE_DISABLED"));
            }
        }
    }
    let mut keys = std::collections::HashSet::new();
    let mut users = Vec::new();
    let mut roles = Vec::new();
    for entry in assignments {
        let key = (
            string(entry, "type")?,
            string(entry, "subjectType")?,
            string(entry, "subjectId")?,
        );
        if !keys.insert(key) {
            return Err(Error::invalid());
        }
        let subject = auth::uuid(&entry["subjectId"])?;
        if entry["subjectType"] == "user" {
            users.push(subject)
        } else {
            roles.push(subject)
        }
    }
    let labels = org::labels(tx, a, users, roles).await?;
    if assignments
        .iter()
        .any(|v| !labels.contains_key(v["subjectId"].as_str().unwrap_or("")))
    {
        return Err(Error::invalid());
    }
    let count = db::one(
        tx,
        "SELECT count(*)::int AS n \
         FROM modeling_responsibilities \
         WHERE org_id=$1 AND process_id=$2 AND element_id<>$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    if count["n"].as_u64().unwrap_or(10000) + assignments.len() as u64 > 10000 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    if input["revision"].as_u64().unwrap_or(u64::MAX) >= 9007199254740991 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    db::execute(
        tx,
        "DELETE FROM modeling_responsibilities \
         WHERE org_id=$1 AND process_id=$2 AND element_id=$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    for entry in assignments {
        let subject = auth::uuid(&entry["subjectId"])?;
        let user = entry["subjectType"] == "user";
        db::execute(
            tx,
            "INSERT INTO modeling_responsibilities(org_id,process_id,element_id,\
             responsibility_type,subject_type,subject_id,user_id,role_id) \
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            &[
                id(a.org),
                id(process),
                text(element),
                text(string(entry, "type")?),
                text(string(entry, "subjectType")?),
                id(subject),
                Param::Id(user.then_some(subject)),
                Param::Id((!user).then_some(subject)),
            ],
        )
        .await?;
    }
    db::execute(
        tx,
        "INSERT INTO modeling_responsibility_heads(org_id,process_id,revision) \
         VALUES($1,$2,1) \
         ON CONFLICT(org_id,process_id) \
         DO UPDATE SET revision=modeling_responsibility_heads.revision+1",
        &[id(a.org), id(process)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "document.responsibilities.updated",
        process,
        None,
        json!({"element":element}),
    )
    .await?;
    responsibilities(tx, a, process, element).await
}

pub(crate) async fn restoration_subjects_available(
    tx: &mut Tx,
    a: &Actor,
    assignments: &Value,
) -> Result<bool> {
    let rows = assignments.as_array().ok_or_else(Error::internal)?;
    let mut users = Vec::new();
    let mut roles = Vec::new();
    for row in rows {
        let subject = auth::uuid(&row["subjectId"])?;
        if row["subjectType"] == "user" {
            users.push(subject)
        } else {
            roles.push(subject)
        }
    }
    let labels = org::labels(tx, a, users, roles).await?;
    Ok(rows
        .iter()
        .all(|row| labels.contains_key(row["subjectId"].as_str().unwrap_or(""))))
}
pub(crate) async fn restore_responsibilities(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    assignments: &Value,
) -> Result<()> {
    if !restoration_subjects_available(tx, a, assignments).await? {
        return Err(Error::new(409, "RESPONSIBILITY_SUBJECT_UNAVAILABLE"));
    }
    db::execute(
        tx,
        "DELETE FROM modeling_responsibilities WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    db::execute(
        tx,
        "INSERT INTO modeling_responsibilities(org_id,process_id,element_id,\
         responsibility_type,subject_type,subject_id,user_id,role_id) \
         SELECT $1,$2,r.\"elementId\",r.type,r.\"subjectType\",r.\"subjectId\",\
         CASE WHEN r.\"subjectType\"='user' THEN r.\"subjectId\" END,\
         CASE WHEN r.\"subjectType\"='role' THEN r.\"subjectId\" END \
         FROM jsonb_to_recordset($3::jsonb) AS r(\"elementId\" text,type text,\
         \"subjectType\" text,\"subjectId\" uuid)",
        &[
            id(a.org),
            id(process),
            crate::infrastructure::database::json(assignments),
        ],
    )
    .await?;
    db::execute(
        tx,
        "INSERT INTO modeling_responsibility_heads(org_id,process_id,revision) \
         VALUES($1,$2,1) \
         ON CONFLICT(org_id,process_id) \
         DO UPDATE SET revision=modeling_responsibility_heads.revision+1",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(())
}
