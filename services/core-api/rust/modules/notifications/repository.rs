use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, PgPool, Tx, id, json, text},
    modules::authorization::public::Actor,
};
use serde_json::Value;
use uuid::Uuid;

/// A notification to publish for the whole instance. `subject` makes it idempotent: the
/// same kind and subject are written once, whatever the number of server instances.
pub(crate) struct Notice<'a> {
    pub kind: &'a str,
    pub subject: &'a str,
    pub title: &'a str,
    pub link: Option<&'a str>,
    pub data: Value,
    /// Members whose access role grants it receive the notification.
    pub permission: &'a str,
}

/// Publishing belongs to no user: the transaction declares itself to the row policies,
/// like extension-event delivery. It may only write instance notifications.
pub(crate) async fn publisher(pool: &PgPool) -> Result<Tx> {
    let mut tx: Tx = pool.begin().await?.into();
    db::execute(
        &mut tx,
        "SELECT set_config('app.delivery','notifications',true)",
        &[],
    )
    .await?;
    Ok(tx)
}

/// `true` when the notification is new, `false` when it already existed.
pub(crate) async fn publish(tx: &mut Tx, notice: &Notice<'_>) -> Result<bool> {
    let written = db::execute(
        tx,
        "INSERT INTO notifications(id,org_id,kind,subject,title,link,data,permission) \
         VALUES($1,NULL,$2,$3,$4,$5,$6,$7) \
         ON CONFLICT \
         DO NOTHING",
        &[
            id(Uuid::new_v4()),
            text(notice.kind),
            text(notice.subject),
            text(notice.title),
            Param::Text(notice.link.map(str::to_owned)),
            json(&notice.data),
            text(notice.permission),
        ],
    )
    .await?;
    Ok(written == 1)
}

/// A notification for one member of the open organization, written in
/// the actor's own transaction (review kinds only, as the row policy allows). Repeating the same
/// kind, subject and recipient writes nothing.
pub(crate) async fn notify_member(
    tx: &mut Tx,
    a: &Actor,
    recipient: Uuid,
    notice: &Notice<'_>,
) -> Result<()> {
    db::execute(
        tx,
        "INSERT INTO notifications(id,org_id,kind,subject,title,link,data,permission,\
         recipient_id) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) \
         ON CONFLICT \
         DO NOTHING",
        &[
            id(Uuid::new_v4()),
            id(a.org),
            text(notice.kind),
            text(notice.subject),
            text(notice.title),
            Param::Text(notice.link.map(str::to_owned)),
            json(&notice.data),
            text(notice.permission),
            id(recipient),
        ],
    )
    .await?;
    Ok(())
}

/// Most recent first, at most 50. Row policies already keep the notifications of the
/// instance and of the open organization whose permission the role grants; the check is
/// repeated here so that a policy mistake never widens what a member sees.
pub(crate) async fn list(tx: &mut Tx, a: &Actor) -> Result<Vec<Value>> {
    let rows = db::rows(
        tx,
        "SELECT n.id,n.kind,n.title,n.link,n.data,n.permission,\
         (n.recipient_id IS NOT NULL) AS personal,n.created_at AS \"createdAt\",\
         (r.user_id IS NOT NULL) AS read \
         FROM notifications n \
         LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.user_id=$1 \
         WHERE n.org_id IS NULL OR n.org_id=$2 \
         ORDER BY n.created_at DESC, n.id \
         LIMIT 50",
        &[id(a.user), id(a.org)],
    )
    .await?;
    Ok(rows
        .into_iter()
        .filter(|row| {
            row["personal"] == true || row["permission"].as_str().is_some_and(|key| a.can(key))
        })
        .map(|mut row| {
            if let Some(object) = row.as_object_mut() {
                object.remove("permission");
                object.remove("personal");
            }
            row
        })
        .collect())
}

/// Marks one visible notification as read; an invisible or unknown one is not found.
pub(crate) async fn mark_read(tx: &mut Tx, a: &Actor, notification: Uuid) -> Result<()> {
    let row = db::one(
        tx,
        "SELECT permission,(recipient_id IS NOT NULL AND recipient_id=$3) AS mine \
         FROM notifications \
         WHERE id=$1 AND (org_id IS NULL OR org_id=$2)",
        &[id(notification), id(a.org), id(a.user)],
    )
    .await?;
    if row["mine"] != true && !row["permission"].as_str().is_some_and(|key| a.can(key)) {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    db::execute(
        tx,
        "INSERT INTO notification_reads(notification_id,user_id) \
         VALUES($1,$2) \
         ON CONFLICT \
         DO NOTHING",
        &[id(notification), id(a.user)],
    )
    .await?;
    Ok(())
}

/// Marks the given notifications as read; the caller passes only those it listed.
pub(crate) async fn mark_all_read(tx: &mut Tx, a: &Actor, notifications: &[Uuid]) -> Result<()> {
    if notifications.is_empty() {
        return Ok(());
    }
    db::execute(
        tx,
        "INSERT INTO notification_reads(notification_id,user_id) \
         SELECT n.id,$2 \
         FROM notifications n \
         WHERE n.id=ANY($1) \
         ON CONFLICT \
         DO NOTHING",
        &[Param::Ids(notifications.to_vec()), id(a.user)],
    )
    .await?;
    Ok(())
}
