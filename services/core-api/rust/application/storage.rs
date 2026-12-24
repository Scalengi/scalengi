//! A storage quota per organization.
//!
//! Every saved transaction is kept, each version keeps a full copy and inventory objects
//! carry free values: without a ceiling one account fills the database volume, and a full
//! volume stops every organization. The operator sets the ceiling for the instance
//! (`SCALENGI_STORAGE_QUOTA_MB`, megabytes per organization, `0` for none); the writes that
//! grow the stored volume are refused once an organization reaches it.
use crate::{
    application::request::Operation,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx},
};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

/// Megabytes per organization when the operator sets nothing: room for thousands of
/// diagrams with their history, far below the volume of a small server.
pub(crate) const DEFAULT_MB: u64 = 5120;
const MB: u64 = 1024 * 1024;
/// A measure is reused this long, corrected meanwhile by what this process admits.
const FRESH: Duration = Duration::from_secs(60);
/// At the ceiling the measure is taken again sooner, so freed room is seen quickly.
const FULL: Duration = Duration::from_secs(5);

/// Ceiling in bytes read from the setting; `None` when the operator turned it off.
pub(crate) fn limit(setting: Option<String>) -> Result<Option<u64>> {
    let megabytes = match setting.as_deref().map(str::trim) {
        None | Some("") => DEFAULT_MB,
        Some(value) => value.parse::<u64>().map_err(|_| Error::invalid())?,
    };
    // 100 To per organization at most: a larger value is a typing error.
    if megabytes > 100 * 1024 * 1024 {
        return Err(Error::invalid());
    }
    Ok((megabytes > 0).then_some(megabytes * MB))
}

/// How much an admitted request weighs against the quota, relative to its input: a saved
/// transaction or an imported diagram is stored both in the history and as elements.
fn factor(operation: Operation) -> Option<u64> {
    match operation {
        Operation::Commit
        | Operation::ImportProcess
        | Operation::ImportDiagram
        | Operation::ImportHierarchy => Some(2),
        Operation::SaveInventoryObject
        | Operation::BulkInventoryObjects
        | Operation::ImportInventory => Some(1),
        // A publication, a proposal or a restoration copies the diagram: its size is not
        // in the request, the next measure counts it.
        Operation::SubmitProcessDraft
        | Operation::PublishProcessDraft
        | Operation::RestoreProcessVersion => Some(0),
        _ => None,
    }
}

/// Approximate stored size of a decoded value, in one walk.
fn weight(value: &Value) -> u64 {
    match value {
        Value::String(text) => text.len() as u64 + 2,
        Value::Array(items) => items.iter().map(weight).sum::<u64>() + 2,
        Value::Object(fields) => {
            fields
                .iter()
                .map(|(key, value)| key.len() as u64 + 3 + weight(value))
                .sum::<u64>()
                + 2
        }
        _ => 8,
    }
}

struct Known {
    at: Instant,
    bytes: u64,
}

pub(crate) struct Quota {
    limit: Option<u64>,
    known: Mutex<HashMap<Uuid, Known>>,
}
impl Quota {
    pub fn new(limit: Option<u64>) -> Self {
        Self {
            limit,
            known: Mutex::default(),
        }
    }
    /// Refuses a write that grows the stored volume of an organization at its ceiling.
    pub async fn admit(
        &self,
        tx: &mut Tx,
        organization: Uuid,
        operation: Operation,
        input: &Value,
    ) -> Result<()> {
        let (Some(limit), Some(factor)) = (self.limit, factor(operation)) else {
            return Ok(());
        };
        let now = Instant::now();
        let measured = match self.remembered(organization, limit, now) {
            Some(_) => None,
            None => Some(measure(tx, organization).await?),
        };
        self.settle(organization, limit, measured, factor * weight(input), now)
    }
    /// The last measure, while it can still be trusted.
    fn remembered(&self, organization: Uuid, limit: u64, now: Instant) -> Option<u64> {
        let known = self.known.lock().ok()?;
        let entry = known.get(&organization)?;
        let age = now.saturating_duration_since(entry.at);
        let trusted = if entry.bytes >= limit { FULL } else { FRESH };
        (age < trusted).then_some(entry.bytes)
    }
    /// Takes a new measure when there is one, decides, then counts what is admitted until
    /// the next measure.
    fn settle(
        &self,
        organization: Uuid,
        limit: u64,
        measured: Option<u64>,
        incoming: u64,
        now: Instant,
    ) -> Result<()> {
        let mut known = self.known.lock().map_err(|_| Error::internal())?;
        if let Some(bytes) = measured {
            known.insert(organization, Known { at: now, bytes });
        }
        let entry = known.get_mut(&organization).ok_or_else(Error::internal)?;
        if entry.bytes >= limit {
            tracing::warn!(
                event = "storage.quota_reached",
                organization = %organization,
                stored_mb = entry.bytes / MB,
                quota_mb = limit / MB,
                "Storage quota of the organization reached"
            );
            return Err(Error::new(409, "CAPACITY_REACHED"));
        }
        entry.bytes = entry.bytes.saturating_add(incoming);
        Ok(())
    }
}

/// Stored size of what grows without another bound, read from the column sizes: no value
/// is fetched or decompressed. The transaction is already scoped to the organization.
async fn measure(tx: &mut Tx, organization: Uuid) -> Result<u64> {
    let row = db::one(
        tx,
        "SELECT (SELECT COALESCE(sum(pg_column_size(c.payload)),0) FROM modeling_commits c WHERE c.org_id=$1)\
         +(SELECT COALESCE(sum(pg_column_size(e.properties)+length(e.label)+200),0) FROM modeling_elements e WHERE e.org_id=$1)\
         +(SELECT COALESCE(sum(pg_column_size(v.snapshot)+pg_column_size(v.metadata)+pg_column_size(v.responsibilities)+pg_column_size(v.links)),0) FROM process_versions v WHERE v.org_id=$1)\
         +(SELECT COALESCE(sum(pg_column_size(o.values)+pg_column_size(o.translations)),0) FROM inventory_objects o WHERE o.org_id=$1) AS bytes",
        &[Param::Id(Some(organization))],
    )
    .await?;
    row["bytes"]
        .as_u64()
        .or_else(|| row["bytes"].as_str().and_then(|text| text.parse().ok()))
        .ok_or_else(Error::internal)
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_MB, FRESH, FULL, MB, Quota, factor, limit, weight};
    use crate::{
        application::request::Operation,
        error::{Error, Result},
    };
    use serde_json::json;
    use std::time::Instant;
    use uuid::Uuid;

    #[test]
    fn the_setting_is_megabytes_with_a_default_and_an_off_switch() -> Result<()> {
        assert_eq!(limit(None)?, Some(DEFAULT_MB * MB));
        assert_eq!(limit(Some(" ".into()))?, Some(DEFAULT_MB * MB));
        assert_eq!(limit(Some("0".into()))?, None);
        assert_eq!(limit(Some("200".into()))?, Some(200 * MB));
        assert!(limit(Some("-1".into())).is_err());
        assert!(limit(Some("5 Go".into())).is_err());
        assert!(limit(Some("999999999999".into())).is_err());
        Ok(())
    }

    #[test]
    fn only_writes_that_grow_the_volume_are_counted() {
        assert_eq!(factor(Operation::Commit), Some(2));
        assert_eq!(factor(Operation::ImportHierarchy), Some(2));
        assert_eq!(factor(Operation::SaveInventoryObject), Some(1));
        assert_eq!(factor(Operation::PublishProcessDraft), Some(0));
        // Reading, and deleting to free room, are never refused.
        assert_eq!(factor(Operation::Snapshot), None);
        assert_eq!(factor(Operation::DeleteInventoryObject), None);
        assert_eq!(factor(Operation::Leave), None);
        let text = "x".repeat(1000);
        assert!(weight(&json!({"mutations":[{"label":text}]})) >= 1000);
    }

    #[test]
    fn an_organization_at_its_ceiling_is_refused_until_room_is_freed() -> Result<()> {
        let quota = Quota::new(Some(10 * MB));
        let (org, other) = (Uuid::new_v4(), Uuid::new_v4());
        let start = Instant::now();
        // Nothing known yet: the caller measures.
        assert_eq!(quota.remembered(org, 10 * MB, start), None);
        // 4 Mo stored, 5 Mo admitted, then 3 Mo more: the estimate reaches the ceiling
        // without a new measure, and the next write is refused.
        quota.settle(org, 10 * MB, Some(4 * MB), 5 * MB, start)?;
        assert_eq!(quota.remembered(org, 10 * MB, start), Some(9 * MB));
        quota.settle(org, 10 * MB, None, 3 * MB, start)?;
        assert_eq!(quota.remembered(org, 10 * MB, start), Some(12 * MB));
        let Err(refused) = quota.settle(org, 10 * MB, None, MB, start) else {
            return Err(Error::internal());
        };
        assert_eq!(refused.code, "CAPACITY_REACHED");
        // Another organization is not concerned.
        quota.settle(other, 10 * MB, Some(0), MB, start)?;
        // At the ceiling the measure is taken again after a few seconds; room freed
        // meanwhile reopens the writes.
        let later = start + FULL;
        assert_eq!(quota.remembered(org, 10 * MB, later), None);
        quota.settle(org, 10 * MB, Some(2 * MB), MB, later)?;
        assert_eq!(quota.remembered(org, 10 * MB, later), Some(3 * MB));
        // Below the ceiling the measure is kept for a minute.
        assert!(quota.remembered(org, 10 * MB, later + FULL).is_some());
        assert_eq!(quota.remembered(org, 10 * MB, later + FRESH), None);
        Ok(())
    }

    #[test]
    fn no_ceiling_admits_everything() {
        let quota = Quota::new(None);
        assert!(quota.limit.is_none());
        assert_eq!(factor(Operation::Commit).map(|_| quota.limit), Some(None));
    }
}
