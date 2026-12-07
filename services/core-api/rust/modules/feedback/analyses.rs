//! Saved verbatim analyses of the feedbacks, stored in `saved_reports` (source_kind
//! `feedback`). Moved from the removed Views module; the analysis is recomputed
//! from the feedbacks under the current rights each time it is opened.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json, text},
    modules::authorization::public::{self as auth, Actor},
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use uuid::Uuid;
const SELECT: &str = "SELECT id,owner_id AS \"ownerId\",recipe,visibility,version,\
                      updated_at AS \"updatedAt\",owner_id=$2 AS \"canEdit\" \
                      FROM saved_reports \
                      WHERE org_id=$1 AND source_kind='feedback' AND (owner_id=$2 \
                      OR visibility='organization')";
pub(crate) async fn list(tx: &mut Tx, a: &Actor) -> Result<Value> {
    Ok(
        json!({"reports":db::rows(tx,db::Statement::new(SELECT).push(" ORDER BY updated_at DESC,id LIMIT 250"),&[id(a.org),id(a.user)]).await?}),
    )
}
pub(crate) async fn read(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    db::one(
        tx,
        db::Statement::new("").push(SELECT).push(" AND id=$3"),
        &[id(a.org), id(a.user), id(key)],
    )
    .await
}
pub(crate) async fn save(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    v: &Value,
    p: &Protocol,
) -> Result<Value> {
    super::reads::report(tx, a, &v["recipe"]["query"], p).await?;
    let old = db::rows(
        tx,
        db::Statement::new("").push(SELECT).push(" AND id=$3"),
        &[id(a.org), id(a.user), id(key)],
    )
    .await?;
    if let Some(old) = old.first() {
        if old["ownerId"] != a.user.to_string() {
            return Err(Error::new(403, "FORBIDDEN"));
        }
        if old["version"] != v["expectedVersion"] {
            return Err(Error::new(409, "REPORT_VERSION_CONFLICT"));
        }
        db::execute(
            tx,
            "UPDATE saved_reports \
             SET recipe=$4,visibility=$5,version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND id=$2 AND owner_id=$3 AND source_kind='feedback'",
            &[
                id(a.org),
                id(key),
                id(a.user),
                json(&v["recipe"]),
                text(string(v, "visibility")?),
            ],
        )
        .await?;
    } else {
        if !v["expectedVersion"].is_null() {
            return Err(Error::new(409, "REPORT_VERSION_CONFLICT"));
        }
        let count = db::one(
            tx,
            "SELECT count(*) AS count FROM saved_reports WHERE org_id=$1 AND owner_id=$2",
            &[id(a.org), id(a.user)],
        )
        .await?;
        if count["count"].as_u64().unwrap_or(250) >= 250 {
            return Err(Error::new(409, "CAPACITY_REACHED"));
        }
        db::execute(
            tx,
            "INSERT INTO saved_reports(org_id,id,owner_id,inventory_id,source_kind,recipe,\
             visibility) \
             VALUES($1,$2,$3,NULL,'feedback',$4,$5)",
            &[
                id(a.org),
                id(key),
                id(a.user),
                json(&v["recipe"]),
                text(string(v, "visibility")?),
            ],
        )
        .await?;
    }
    auth::audit(tx, a, "report.saved", key).await?;
    read(tx, a, key).await
}
pub(crate) async fn delete(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    let old = read(tx, a, key).await?;
    if old["ownerId"] != a.user.to_string() {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    if old["version"] != v["expectedVersion"] {
        return Err(Error::new(409, "REPORT_VERSION_CONFLICT"));
    }
    db::execute(
        tx,
        "DELETE FROM saved_reports \
         WHERE org_id=$1 AND id=$2 AND owner_id=$3 AND version=$4 \
         AND source_kind='feedback'",
        &[
            id(a.org),
            id(key),
            id(a.user),
            Param::Int(v["expectedVersion"].as_i64().ok_or_else(Error::invalid)?),
        ],
    )
    .await?;
    auth::audit(tx, a, "report.deleted", key).await?;
    Ok(json!({"ok":true}))
}
