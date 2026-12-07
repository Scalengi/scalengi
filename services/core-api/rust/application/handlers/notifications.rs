//! Notification center and update status.
use crate::{
    application::{
        releases::{RELEASE_KIND, Releases},
        request::{Command, Operation},
    },
    error::{Error, Result},
    infrastructure::database as db,
    modules::{authorization::public as auth, notifications::public as notifications},
};
use serde_json::{Value, json};
use uuid::Uuid;

pub(super) async fn execute(
    releases: &Releases,
    tx: &mut db::Tx,
    a: &auth::Actor,
    command: Command,
) -> Result<Value> {
    match command.operation {
        Operation::Notifications => {}
        Operation::MarkNotificationRead => {
            notifications::mark_read(tx, a, command.target.id()?).await?;
        }
        Operation::MarkNotificationsRead => {
            let listed: Vec<Uuid> = visible(releases, tx, a)
                .await?
                .iter()
                .filter(|item| item["read"] != true)
                .filter_map(|item| item["id"].as_str().and_then(|id| Uuid::parse_str(id).ok()))
                .collect();
            notifications::mark_all_read(tx, a, &listed).await?;
        }
        Operation::UpdateStatus => return Ok(releases.status()),
        _ => return Err(Error::internal()),
    }
    let items = visible(releases, tx, a).await?;
    let unread = items.iter().filter(|item| item["read"] != true).count();
    Ok(json!({ "notifications": items, "unread": unread }))
}

/// Notifications the member may see now: a release already installed no longer shows, and
/// only the newest available release is kept (they are listed most recent first).
async fn visible(releases: &Releases, tx: &mut db::Tx, a: &auth::Actor) -> Result<Vec<Value>> {
    let mut release_seen = false;
    Ok(notifications::list(tx, a)
        .await?
        .into_iter()
        .filter(|item| releases.current(item))
        .filter(|item| {
            if item["kind"] != RELEASE_KIND {
                return true;
            }
            !std::mem::replace(&mut release_seen, true)
        })
        .collect())
}
