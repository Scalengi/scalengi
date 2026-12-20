//! Feed tokens and the readable rows behind the OData feed.
use super::model::Feed;
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
    },
    protocol::string,
};
use serde_json::{Value, json};
use uuid::Uuid;

/// Visible prefix of every feed token, so that it is never mistaken for another secret.
pub(crate) const TOKEN_PREFIX: &str = "sgo_";
const ACTIVE_TOKENS: i64 = 10;
/// Readable scope loaded for one request; beyond it, the caller narrows to one catalog.
const MAX_DIAGRAMS: i64 = 20_000;
const COLUMNS: &str = "id,name,prefix,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"createdAt\",to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"expiresAt\",to_char(last_used_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"lastUsedAt\",to_char(revoked_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"revokedAt\"";

fn hash(token: &str) -> String {
    crate::infrastructure::digest::sha256(token.as_bytes())
}

/// Shape of a token as issued: the prefix and 64 lowercase hexadecimal characters.
pub(crate) fn well_formed(token: &str) -> bool {
    token.len() == TOKEN_PREFIX.len() + 64
        && token.starts_with(TOKEN_PREFIX)
        && token[TOKEN_PREFIX.len()..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn issue() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| Error::internal())?;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("{TOKEN_PREFIX}{hex}"))
}

/// The member's own tokens in this organization, newest first.
pub(crate) async fn tokens(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let rows = db::rows(
        tx,
        db::Statement::new("SELECT ").push(COLUMNS).push(
            " \
             FROM odata_feed_tokens \
             WHERE org_id=$1 AND user_id=$2 \
             ORDER BY created_at DESC,id \
             LIMIT 100",
        ),
        &[id(a.org), id(a.user)],
    )
    .await?;
    Ok(json!({ "tokens": rows }))
}

pub(crate) async fn create(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    let name = string(input, "name")?.trim().to_owned();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(Error::invalid());
    }
    let days = input["expiresInDays"].as_i64().ok_or_else(Error::invalid)?;
    if ![30, 90, 365].contains(&days) {
        return Err(Error::invalid());
    }
    let active = db::one(
        tx,
        "SELECT count(*)::bigint AS n \
         FROM odata_feed_tokens \
         WHERE org_id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now()",
        &[id(a.org), id(a.user)],
    )
    .await?;
    if active["n"].as_i64().unwrap_or(ACTIVE_TOKENS) >= ACTIVE_TOKENS {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    let token = issue()?;
    let key = Uuid::new_v4();
    let row = db::one(
        tx,
        db::Statement::new(
            "INSERT INTO odata_feed_tokens(org_id,id,user_id,name,prefix,token_hash,\
             expires_at) \
             VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(days=>$7::int)) \
             RETURNING ",
        )
        .push(COLUMNS),
        &[
            id(a.org),
            id(key),
            id(a.user),
            text(name.as_str()),
            text(&token[..8]),
            text(hash(&token)),
            Param::Int(days),
        ],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "odata.token.created",
        key,
        Some(&name),
        json!({"days":days,"expiresAt":row["expiresAt"]}),
    )
    .await?;
    Ok(json!({ "token": token, "record": row }))
}

pub(crate) async fn revoke(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    // Revoking twice writes one event.
    let fresh = db::rows(
        tx,
        "UPDATE odata_feed_tokens \
         SET revoked_at=now() \
         WHERE org_id=$1 AND user_id=$2 AND id=$3 AND revoked_at IS NULL \
         RETURNING id",
        &[id(a.org), id(a.user), id(key)],
    )
    .await?;
    if fresh.is_empty() {
        db::one(
            tx,
            "SELECT id FROM odata_feed_tokens WHERE org_id=$1 AND user_id=$2 AND id=$3",
            &[id(a.org), id(a.user), id(key)],
        )
        .await?;
        auth::audit_unchanged(tx).await?;
    } else {
        auth::audit(tx, a, "odata.token.revoked", key).await?;
    }
    Ok(json!({ "ok": true }))
}

/// The organization's tokens still in use, with their member, for the
/// people who manage members (row policy of the feed tokens). No secret is stored.
pub(crate) async fn organization_tokens(tx: &mut Tx, a: &Actor) -> Result<Value> {
    a.require("members.manage")?;
    let rows = db::rows(
        tx,
        db::Statement::new("SELECT ")
            .push("t.id,t.name,t.prefix,to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"createdAt\",to_char(t.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"expiresAt\",to_char(t.last_used_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"lastUsedAt\",NULL::text AS \"revokedAt\",jsonb_build_object('id',t.user_id,'name',coalesce(x.name,'')) AS member")
            .push(" \
                   FROM odata_feed_tokens t \
                   LEFT JOIN accounts x ON x.id=t.user_id \
                   WHERE t.org_id=$1 AND t.revoked_at IS NULL AND t.expires_at>now() \
                   ORDER BY x.name,t.created_at DESC,t.id \
                   LIMIT 1000"),
        &[id(a.org)],
    )
    .await?;
    Ok(json!({ "tokens": rows }))
}

/// Revokes any member's token of the organization; the event names the member.
pub(crate) async fn revoke_member_token(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    a.require("members.manage")?;
    let fresh = db::rows(
        tx,
        "UPDATE odata_feed_tokens \
         SET revoked_at=now() \
         WHERE org_id=$1 AND id=$2 AND revoked_at IS NULL \
         RETURNING user_id AS \"userId\",name",
        &[id(a.org), id(key)],
    )
    .await?;
    match fresh.first() {
        Some(row) => {
            auth::audit_detail(
                tx,
                a,
                "odata.token.revoked",
                key,
                row["name"].as_str(),
                json!({"member": row["userId"]}),
            )
            .await?;
        }
        None => {
            db::one(
                tx,
                "SELECT id FROM odata_feed_tokens WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(key)],
            )
            .await?;
            auth::audit_unchanged(tx).await?;
        }
    }
    Ok(json!({ "ok": true }))
}

/// Removes one of the member's own tokens, revoked or still active. The digest
/// goes with the row, so the secret can never be resolved again. The event is written
/// first and keeps the name, which the trail could no longer read afterwards.
pub(crate) async fn delete(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    let row = db::one(
        tx,
        "SELECT name,revoked_at IS NOT NULL AS revoked \
         FROM odata_feed_tokens \
         WHERE org_id=$1 AND user_id=$2 AND id=$3",
        &[id(a.org), id(a.user), id(key)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "odata.token.deleted",
        key,
        row["name"].as_str(),
        json!({"wasRevoked":row["revoked"]}),
    )
    .await?;
    db::one(
        tx,
        "DELETE FROM odata_feed_tokens \
         WHERE org_id=$1 AND user_id=$2 AND id=$3 \
         RETURNING id",
        &[id(a.org), id(a.user), id(key)],
    )
    .await?;
    Ok(json!({ "ok": true }))
}

/// Organization, member and token behind a live secret; `None` for any refusal, whose
/// reason is never told. Only the digest the request holds becomes visible.
pub(crate) async fn resolve(
    pool: &sqlx_postgres::PgPool,
    secret: &str,
) -> Result<Option<(Uuid, Uuid, Uuid)>> {
    if !well_formed(secret) {
        return Ok(None);
    }
    let digest = hash(secret);
    let mut tx = db::begin(pool, Uuid::nil(), None).await?;
    db::execute(
        &mut tx,
        "SELECT set_config('app.feed_token_hash',$1,true)",
        &[text(&digest)],
    )
    .await?;
    let rows = db::rows(
        &mut tx,
        "SELECT org_id,user_id,id \
         FROM odata_feed_tokens \
         WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()",
        &[text(&digest)],
    )
    .await?;
    tx.commit().await?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    Ok(Some((
        auth::uuid(&row["org_id"])?,
        auth::uuid(&row["user_id"])?,
        auth::uuid(&row["id"])?,
    )))
}

/// Last use, recorded at most once an hour so that a refresh does not write on every page.
pub(crate) async fn touch(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<()> {
    db::execute(
        tx,
        "UPDATE odata_feed_tokens \
         SET last_used_at=now() \
         WHERE org_id=$1 AND user_id=$2 AND id=$3 AND (last_used_at IS NULL \
         OR last_used_at<now()-interval '1 hour')",
        &[id(a.org), id(a.user), id(key)],
    )
    .await?;
    Ok(())
}

/// Everything the caller reads in scope, with the app's rules: readable catalogs, rows
/// shown on the catalog page, diagrams passing `scalengi_can_read_process`. Rights are in
/// the SQL, before any count or page (ADR 0011).
pub(crate) async fn load(tx: &mut Tx, a: &Actor, scope: Option<Uuid>) -> Result<Feed> {
    a.require("process.read")?;
    let mut catalogs = catalog::list(tx, a).await?;
    if let Some(scope) = scope {
        catalogs.retain(|c| c["id"] == scope.to_string());
        if catalogs.is_empty() {
            return Err(Error::new(404, "NOT_FOUND"));
        }
    }
    let ids = catalogs
        .iter()
        .map(|c| auth::uuid(&c["id"]))
        .collect::<Result<Vec<_>>>()?;
    let params = [id(a.org), Param::Ids(ids), id(a.user)];
    let categories = db::rows(
        tx,
        "SELECT c.id,c.catalog_id AS \"catalogId\",c.name,c.description,c.position \
         FROM categories c \
         WHERE c.org_id=$1 AND c.catalog_id=ANY($2::uuid[]) \
         AND (scalengi_can_read_catalog(c.org_id,c.catalog_id,$3) \
         OR scalengi_category_right(c.org_id,c.id,$3) IS NOT NULL \
         OR EXISTS(SELECT 1 FROM processes p \
         WHERE p.org_id=c.org_id AND p.category_id=c.id \
         AND scalengi_can_read_process(p.org_id,p.id,$3))) \
         ORDER BY c.catalog_id,c.position,c.name,c.id \
         LIMIT 50000",
        &params,
    )
    .await?;
    let diagrams = db::rows(
        tx,
        db::Statement::new(
            "SELECT p.id,p.catalog_id AS \"catalogId\",p.category_id AS \"categoryId\",\
             p.parent_id AS \"parentId\",p.position,\
             scalengi_reader_text(p.org_id,p.id,$3,'name',p.name) AS name,\
             scalengi_reader_text(p.org_id,p.id,$3,'description',\
             p.description) AS description,scalengi_shown_status(p.org_id,p.id,$3) AS status,\
             CASE WHEN EXISTS(SELECT 1 FROM process_versions v \
             WHERE v.org_id=p.org_id AND v.process_id=p.id \
             AND v.status='published') THEN 'published' WHEN EXISTS(SELECT 1 \
             FROM process_versions v \
             WHERE v.org_id=p.org_id AND v.process_id=p.id \
             AND v.status='review') THEN 'review' ELSE 'unpublished' END AS \
             \"publicationStatus\",\
             (SELECT v.number FROM process_versions v \
             WHERE v.org_id=p.org_id AND v.process_id=p.id \
             AND v.status='published') AS \"publishedVersion\",\
             (SELECT to_char(coalesce(max(e.created_at),\
             max(v.updated_at)) AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') \
             FROM process_versions v \
             LEFT JOIN process_version_events e ON e.org_id=v.org_id \
             AND e.process_id=v.process_id AND e.version_id=v.id AND e.to_status='published' \
             WHERE v.org_id=p.org_id AND v.process_id=p.id \
             AND v.status='published') AS \"publishedAt\",\
             to_char(p.updated_at AT TIME ZONE 'UTC',\
             'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"updatedAt\" \
             FROM processes p \
             WHERE p.org_id=$1 AND p.catalog_id=ANY($2::uuid[]) \
             AND scalengi_can_read_process(p.org_id,p.id,$3) \
             ORDER BY p.id \
             LIMIT ",
        )
        .number(MAX_DIAGRAMS as usize + 1),
        &params,
    )
    .await?;
    if diagrams.len() as i64 > MAX_DIAGRAMS {
        return Err(Error::new(413, "ODATA_SCOPE_TOO_LARGE"));
    }
    catalogs.sort_by(|x, y| {
        x["name"]
            .as_str()
            .cmp(&y["name"].as_str())
            .then_with(|| x["id"].as_str().cmp(&y["id"].as_str()))
    });
    let mut numbers = std::collections::HashMap::new();
    for c in &catalogs {
        numbers.extend(catalog::catalog_numbers(tx, a, auth::uuid(&c["id"])?).await?);
    }
    let mut feed = Feed::build(catalogs, categories, diagrams);
    feed.renumber(&numbers);
    Ok(feed)
}
