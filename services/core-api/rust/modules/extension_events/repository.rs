use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, PgPool, Tx, id, json, text},
    modules::authorization::public::Actor,
};
use serde_json::Value;
use uuid::Uuid;

/// Part of the caller's transaction: the event exists if and only if the use case commits.
pub(crate) async fn enqueue(
    tx: &mut Tx,
    a: &Actor,
    extension: &str,
    kind: &str,
    payload: &Value,
) -> Result<Uuid> {
    let event = Uuid::new_v4();
    db::execute(
        tx,
        "INSERT INTO extension_events(id,org_id,extension,kind,actor_id,payload) \
         VALUES($1,$2,$3,$4,$5,$6)",
        &[
            id(event),
            id(a.org),
            text(extension),
            text(kind),
            id(a.user),
            json(payload),
        ],
    )
    .await?;
    Ok(event)
}

/// Delivery belongs to no user: its transaction declares itself to the row policies.
pub(crate) async fn delivery(pool: &PgPool) -> Result<Tx> {
    let mut tx: Tx = pool.begin().await?.into();
    db::execute(
        &mut tx,
        "SELECT set_config('app.delivery','extension-events',true)",
        &[],
    )
    .await?;
    Ok(tx)
}

/// Oldest first: the events of one extension are delivered in the order they were written.
pub(crate) async fn pending(tx: &mut Tx, limit: i64) -> Result<Vec<Value>> {
    db::rows(
        tx,
        "SELECT id,org_id AS \"organization\",extension,kind,actor_id AS \"actor\",\
         payload \
         FROM extension_events \
         WHERE settled_at IS NULL \
         ORDER BY sequence \
         LIMIT $1",
        &[Param::Int(limit.clamp(1, 100))],
    )
    .await
}

/// `delivered`, or `rejected` when the extension refuses the event for good.
pub(crate) async fn settle(tx: &mut Tx, event: Uuid, outcome: &str) -> Result<()> {
    if !["delivered", "rejected"].contains(&outcome) {
        return Err(Error::internal());
    }
    db::execute(
        tx,
        "UPDATE extension_events \
         SET settled_at=clock_timestamp(),outcome=$2,attempts=attempts+1 \
         WHERE id=$1 AND settled_at IS NULL",
        &[id(event), text(outcome)],
    )
    .await?;
    Ok(())
}

pub(crate) async fn postpone(tx: &mut Tx, event: Uuid) -> Result<()> {
    db::execute(
        tx,
        "UPDATE extension_events \
         SET attempts=attempts+1 \
         WHERE id=$1 AND settled_at IS NULL",
        &[id(event)],
    )
    .await?;
    Ok(())
}
