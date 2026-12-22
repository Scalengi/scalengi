//! Opaque bearer links point to one immutable published copy, never a live document.
use super::inputs::PublicShareInput;
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Tx, id, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use uuid::Uuid;
const COLUMNS: &str = "s.id,s.version_id AS \"versionId\",v.number AS \"versionNumber\",s.created_at AS \"createdAt\",s.expires_at AS \"expiresAt\",s.revoked_at AS \"revokedAt\"";
fn hash(token: &str) -> String {
    crate::infrastructure::digest::sha256(token.as_bytes())
}
pub(crate) async fn list(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    catalog::manage_process(tx, a, process, "process.share").await?;
    Ok(
        json!({"shares":db::rows(tx,db::Statement::new("SELECT ").push(COLUMNS).push(" \
                FROM process_public_shares s \
                JOIN process_versions v ON v.org_id=s.org_id AND v.process_id=s.process_id \
                AND v.id=s.version_id \
                WHERE s.org_id=$1 AND s.process_id=$2 \
                ORDER BY s.created_at DESC \
                LIMIT 64"),&[id(a.org),id(process)]).await?}),
    )
}
pub(crate) async fn create(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    input: &PublicShareInput,
) -> Result<Value> {
    catalog::manage_process(tx, a, process, "process.share").await?;
    let count = db::one(
        tx,
        "SELECT count(*)::int AS n \
         FROM process_public_shares \
         WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    if count["n"].as_u64().unwrap_or(64) >= 64 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    let published = db::rows(
        tx,
        "SELECT id \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND status='published'",
        &[id(a.org), id(process)],
    )
    .await?;
    let version = published
        .first()
        .ok_or(Error::new(409, "PUBLISHED_VERSION_REQUIRED"))?;
    let days = input.expires_in_days.get();
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let share = Uuid::new_v4();
    let row = db::one(
        tx,
        "INSERT INTO process_public_shares(org_id,process_id,id,version_id,token_hash,\
         created_by,expires_at) \
         VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(days=>$7::int)) \
         RETURNING expires_at AS \"expiresAt\"",
        &[
            id(a.org),
            id(process),
            id(share),
            id(auth::uuid(&version["id"])?),
            text(hash(&token)),
            id(a.user),
            db::Param::Int(days),
        ],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "document.public-share.created",
        process,
        None,
        json!({"days":days,"expiresAt":row["expiresAt"]}),
    )
    .await?;
    Ok(json!({"id":share,"token":token,"expiresAt":row["expiresAt"]}))
}
pub(crate) async fn revoke(tx: &mut Tx, a: &Actor, process: Uuid, share: Uuid) -> Result<Value> {
    catalog::manage_process(tx, a, process, "process.share").await?;
    db::one(
        tx,
        "UPDATE process_public_shares \
         SET revoked_at=COALESCE(revoked_at,now()) \
         WHERE org_id=$1 AND process_id=$2 AND id=$3 \
         RETURNING id",
        &[id(a.org), id(process), id(share)],
    )
    .await?;
    auth::audit(tx, a, "document.public-share.revoked", process).await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn public_read(tx: &mut Tx, token: &str, p: &Protocol) -> Result<Value> {
    if token.len() != 64
        || !token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    db::execute(
        tx,
        "SELECT set_config('app.public_token_hash',$1,true)",
        &[text(hash(token))],
    )
    .await?;
    let share = db::one(
        tx,
        "SELECT org_id,process_id,version_id,expires_at AS \"expiresAt\" \
         FROM process_public_shares \
         WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()",
        &[text(hash(token))],
    )
    .await?;
    db::execute(
        tx,
        "SELECT set_config('app.org_id',$1,true)",
        &[text(string(&share, "org_id")?)],
    )
    .await?;
    let row = db::one(
        tx,
        "SELECT v.number,v.snapshot,v.metadata \
         FROM process_versions v \
         JOIN process_public_shares s ON s.org_id=v.org_id AND s.process_id=v.process_id \
         AND s.version_id=v.id \
         JOIN processes p ON p.org_id=v.org_id AND p.id=v.process_id \
         AND p.status<>'archived' \
         WHERE v.org_id=$1 AND v.process_id=$2 AND v.id=$3 AND s.token_hash=$4 \
         AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() FOR SHARE OF s",
        &[
            id(auth::uuid(&share["org_id"])?),
            id(auth::uuid(&share["process_id"])?),
            id(auth::uuid(&share["version_id"])?),
            text(hash(token)),
        ],
    )
    .await?;
    if !p.accepts_document_package(&row["snapshot"]["packageVersion"])
        || !p.declares_shapes(&row["snapshot"]["libraries"], &row["snapshot"]["document"])
    {
        return Err(Error::new(409, "MODELING_VERSION_INCOMPATIBLE"));
    }
    // Archiving the entry closes its public links (restoring reopens them).
    // Explicit allowlist: no identity, business relations, responsibility directory or version history.
    Ok(
        json!({"name":row["metadata"]["name"],"description":row["metadata"]["description"],"versionNumber":row["number"],"expiresAt":share["expiresAt"],"snapshot":row["snapshot"]}),
    )
}
