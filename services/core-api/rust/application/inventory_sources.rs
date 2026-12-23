//! OData sources of inventories: requests whose network step runs outside any
//! transaction, and the background runs. A run reads its plan as a member, fetches,
//! then writes as that member; the scheduler only keeps leases and the history.
use super::request::{Command, Operation};
use crate::{
    context::Session,
    error::{Error, Result},
    infrastructure::{
        database as db,
        odata::{Client, Failure, MAX_PAGES},
        secrets::SecretBox,
    },
    modules::{
        authorization::public as auth, inventory::public as inventory, organization::public as org,
    },
    protocol::Protocol,
};
use serde_json::{Value, json};
use std::time::Duration;

pub(crate) struct Connectors {
    pub client: Client,
    pub secrets: Option<SecretBox>,
    /// Wakes the runner right after a manual run is asked for.
    pub wake: tokio::sync::Notify,
}
impl Connectors {
    pub fn new(local: bool, key: Option<&str>) -> Result<Self> {
        Ok(Self {
            client: Client::new(local)?,
            secrets: key.map(SecretBox::parse).transpose()?,
            wake: tokio::sync::Notify::new(),
        })
    }
}

pub(crate) fn handles(operation: Operation) -> bool {
    matches!(
        operation,
        Operation::InventorySource
            | Operation::SaveInventorySource
            | Operation::DeleteInventorySource
            | Operation::DiscoverInventorySource
            | Operation::PreviewInventorySource
            | Operation::SyncInventorySource
    )
}

/// Same admission as every scoped request: membership, role ceiling, enabled module.
async fn scope(
    pool: &sqlx_postgres::PgPool,
    session: &Session,
    organization: uuid::Uuid,
    operation: Operation,
    target: Option<uuid::Uuid>,
) -> Result<(db::Tx, auth::Actor)> {
    let (mut tx, actor) = auth::scoped(
        pool,
        session,
        organization,
        operation.exclusive_organization(),
    )
    .await?;
    super::handlers::admit(&mut tx, &actor, &operation, target).await?;
    if org::modules(&mut tx, &actor).await?["inventory"] != true {
        return Err(Error::new(403, "MODULE_DISABLED"));
    }
    Ok((tx, actor))
}

const REQUEST: Duration = Duration::from_secs(15);
const PAGE: Duration = Duration::from_secs(30);

fn remote(failure: Failure) -> Error {
    Error::new(422, failure.code)
}

pub(super) async fn execute(
    pool: &sqlx_postgres::PgPool,
    protocol: &Protocol,
    connectors: &Connectors,
    session: &Session,
    organization: Option<uuid::Uuid>,
    command: Command,
) -> Result<Value> {
    let Command {
        operation,
        target,
        input,
        ..
    } = command;
    let organization = organization.ok_or_else(Error::invalid)?;
    let key = target.id()?;
    let encryption = connectors.secrets.is_some();
    let secrets = connectors.secrets.as_ref();
    let client = &connectors.client;
    let name = operation.name()?;
    let mut value = match operation {
        Operation::DiscoverInventorySource => {
            let input = protocol.input("inventorySourceDiscoverInput", input)?;
            let (mut tx, actor) = scope(pool, session, organization, operation, Some(key)).await?;
            let (service, credentials, _) =
                inventory::connection(&mut tx, &actor, key, &input, client, secrets).await?;
            tx.commit().await?;
            let sets = client
                .metadata(&service, &credentials, REQUEST)
                .await
                .map_err(remote)?;
            json!({ "entitySets": sets.iter().map(|set| json!({
                "name": set.name,
                "entityType": set.entity_type,
                "key": set.key,
                "properties": set.properties.iter().map(|p| json!({
                    "name": p.name, "type": p.kind, "nullable": p.nullable,
                })).collect::<Vec<_>>(),
            })).collect::<Vec<_>>() })
        }
        Operation::PreviewInventorySource => {
            let input = protocol.input("inventorySourcePreviewInput", input)?;
            let (mut tx, actor) = scope(pool, session, organization, operation, Some(key)).await?;
            let (service, credentials, d) =
                inventory::connection(&mut tx, &actor, key, &input, client, secrets).await?;
            let feed = inventory::preview_feed(&d, &input, service, credentials)?;
            tx.commit().await?;
            let sets = client
                .metadata(&feed.service, &feed.credentials, REQUEST)
                .await
                .map_err(remote)?;
            let plan = feed.plan(&sets).map_err(remote)?;
            let mut rows = Vec::new();
            let mut error = None;
            let first =
                Client::entity_url(&plan.service, &plan.entity_set, &plan.select(), Some(20));
            let page = match first {
                Ok(url) => {
                    client
                        .page(&plan.service, &url, &plan.credentials, REQUEST)
                        .await
                }
                Err(failure) => Err(failure),
            };
            match page {
                Ok(page) => {
                    for row in page.rows.iter().take(20) {
                        match plan.row(row) {
                            Ok((key, values)) => rows.push(json!({ "key": key, "values": values })),
                            Err(failure) => {
                                error = Some(failure);
                                break;
                            }
                        }
                    }
                }
                Err(failure) => error = Some(failure),
            }
            json!({
                "attributes": plan.fields(),
                "rows": rows,
                "error": error.map(|f| json!({ "code": f.code, "detail": f.detail })),
            })
        }
        _ => {
            let (mut tx, actor) = scope(pool, session, organization, operation, Some(key)).await?;
            let value = match operation {
                Operation::InventorySource => {
                    inventory::source(&mut tx, &actor, key, encryption).await?
                }
                Operation::SaveInventorySource => {
                    let input = protocol.input("inventorySourceInput", input)?;
                    inventory::save_source(&mut tx, &actor, key, &input, client, secrets).await?
                }
                Operation::DeleteInventorySource => {
                    inventory::delete_source(&mut tx, &actor, key, encryption).await?
                }
                Operation::SyncInventorySource => {
                    let input = protocol.input("inventorySourceSyncInput", input)?;
                    let accepted = input["acceptRun"]
                        .as_str()
                        .map(|run| uuid::Uuid::parse_str(run).map_err(|_| Error::invalid()))
                        .transpose()?;
                    inventory::request_sync(&mut tx, &actor, key, accepted, encryption).await?
                }
                _ => return Err(Error::new(404, "NOT_FOUND")),
            };
            tx.commit().await?;
            // Saving connects the feed: its first run starts at once too.
            if matches!(
                operation,
                Operation::SyncInventorySource | Operation::SaveInventorySource
            ) {
                connectors.wake.notify_one();
            }
            value
        }
    };
    protocol.response(&name, &mut value)?;
    Ok(value)
}

/// Fetch and write of one claimed source; `Ok(Err)` is a run failure to record.
async fn run(
    pool: &sqlx_postgres::PgPool,
    connectors: &Connectors,
    claimed: &inventory::Claimed,
) -> Result<std::result::Result<inventory::Counts, Failure>> {
    let (mut tx, actor) = auth::scoped_user(pool, claimed.actor, claimed.org, false).await?;
    if org::modules(&mut tx, &actor).await?["inventory"] != true {
        return Ok(Err(Failure::new("MODULE_DISABLED")));
    }
    let feed = inventory::sync_plan(
        &mut tx,
        &actor,
        claimed.inventory,
        &connectors.client,
        connectors.secrets.as_ref(),
    )
    .await?;
    tx.commit().await?;
    // The structure is read again on every run; the inventory follows it.
    let sets = match connectors
        .client
        .metadata(&feed.service, &feed.credentials, REQUEST)
        .await
    {
        Ok(sets) => sets,
        Err(failure) => return Ok(Err(failure)),
    };
    let plan = match feed.plan(&sets) {
        Ok(plan) => plan,
        Err(failure) => return Ok(Err(failure)),
    };
    let mut url = match Client::entity_url(&plan.service, &plan.entity_set, &plan.select(), None) {
        Ok(url) => url,
        Err(failure) => return Ok(Err(failure)),
    };
    let mut rows = Vec::new();
    let mut complete = false;
    for _ in 0..MAX_PAGES {
        let page = match connectors
            .client
            .page(&plan.service, &url, &plan.credentials, PAGE)
            .await
        {
            Ok(page) => page,
            Err(failure) => return Ok(Err(failure)),
        };
        for row in &page.rows {
            if rows.len() >= inventory::MAX_ROWS {
                return Ok(Err(Failure::new("ODATA_ROW_LIMIT")));
            }
            match plan.row(row) {
                Ok(row) => rows.push(row),
                Err(failure) => return Ok(Err(failure)),
            }
        }
        match page.next {
            Some(next) => url = next,
            None => {
                complete = true;
                break;
            }
        }
    }
    if !complete {
        return Ok(Err(Failure::new("ODATA_PAGE_LIMIT")));
    }
    let (mut tx, actor) = auth::scoped_user(pool, claimed.actor, claimed.org, true).await?;
    let outcome = inventory::sync_apply(&mut tx, &actor, claimed.inventory, &plan, rows).await?;
    if outcome.is_ok() {
        tx.commit().await?;
    }
    Ok(outcome)
}

/// One round of the runner: claims due sources and runs them one after the other.
pub(crate) async fn run_due(pool: &sqlx_postgres::PgPool, connectors: &Connectors) -> Result<()> {
    for claimed in inventory::claim(pool, 4).await? {
        let outcome = match run(pool, connectors, &claimed).await {
            Ok(outcome) => outcome,
            Err(error) => Err(Failure::new(error.code)),
        };
        if outcome.is_err() {
            // Best effort: a member who lost access has no scope to audit in.
            if let Ok((mut tx, actor)) =
                auth::scoped_user(pool, claimed.actor, claimed.org, false).await
                && inventory::audit_failure(&mut tx, &actor, claimed.inventory)
                    .await
                    .is_ok()
            {
                let _ = tx.commit().await;
            }
            tracing::warn!(
                code = outcome.as_ref().err().map_or("", |f| f.code),
                "Inventory source run failed"
            );
        }
        inventory::finish(pool, &claimed, &outcome).await?;
    }
    Ok(())
}
