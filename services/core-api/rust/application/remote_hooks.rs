//! Extension points of the services behind the gateway (ADR 0031).
//!
//! They run while the Core use case holds its transaction and the organization lock, so
//! every call is short and bounded. Reads degrade to a result without overlay; a check
//! that cannot be made refuses the use case; what must happen after commit is an event.
use crate::{
    error::{Error, Result},
    extension::{Hooks, Overlay},
    extension_wire::UNAVAILABLE,
    infrastructure::{database::Tx, extensions::Remote},
    modules::{
        authorization::public::Actor, extension_events::public as events,
        organization::public as org,
    },
};
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

/// A read must not hold the organization lock for long when the service is slow.
const READ: Duration = Duration::from_secs(2);
const CHECK: Duration = Duration::from_secs(3);
pub(crate) const VERSION_RESTORED: &str = "versionRestored";

pub(crate) struct RemoteHooks {
    remote: Arc<Remote>,
}

impl RemoteHooks {
    pub fn new(remote: Arc<Remote>) -> Self {
        Self { remote }
    }
    async fn active(tx: &mut Tx, actor: &Actor, id: &str) -> Result<bool> {
        Ok(org::modules(tx, actor).await?[id] == true)
    }
    /// A check the Core cannot skip: refused when the extension is enabled for the
    /// organization and cannot answer; skipped when the organization does not use it.
    async fn required(
        &self,
        tx: &mut Tx,
        actor: &Actor,
        hook: &str,
        input: Value,
    ) -> Result<Vec<(String, Value)>> {
        let mut answers = Vec::new();
        for target in self.remote.hook_targets(hook) {
            if target.declared == Some(false) {
                continue;
            }
            let active = Self::active(tx, actor, &target.id).await?;
            let unavailable = |active: bool| {
                if active {
                    Err(Error::new(503, UNAVAILABLE))
                } else {
                    Ok(())
                }
            };
            if target.declared.is_none() {
                unavailable(active)?;
                continue;
            }
            match self
                .remote
                .hook(
                    target.index,
                    hook,
                    actor.user,
                    actor.org,
                    input.clone(),
                    CHECK,
                )
                .await
            {
                Ok(answer) => answers.push((target.id, answer)),
                Err(error) if error.code == UNAVAILABLE => unavailable(active)?,
                Err(error) => return Err(error),
            }
        }
        Ok(answers)
    }
}

impl Hooks for RemoteHooks {
    fn inventory_overlay<'a>(
        &'a self,
        tx: &'a mut Tx,
        actor: &'a Actor,
        inventory: Uuid,
        selection: Option<&'a [String]>,
    ) -> BoxFuture<'a, Result<Option<Overlay>>> {
        Box::pin(async move {
            // The temporary member of a preview (ADR 0054) exists in this transaction only:
            // a service could not know it. Stored values are shown.
            if tx.viewing() {
                return Ok(None);
            }
            for target in self.remote.hook_targets("inventoryOverlay") {
                if target.declared != Some(true) || !Self::active(tx, actor, &target.id).await? {
                    continue;
                }
                let input = json!({"inventory":inventory,"selection":selection});
                match self
                    .remote
                    .hook(
                        target.index,
                        "inventoryOverlay",
                        actor.user,
                        actor.org,
                        input,
                        READ,
                    )
                    .await
                {
                    Ok(Value::Null) => {}
                    Ok(answer) if answer["values"].is_object() && answer["summary"].is_object() => {
                        return Ok(Some(Overlay {
                            values: answer["values"].clone(),
                            summary: answer["summary"].clone(),
                        }));
                    }
                    // Stored values are shown rather than failing the page or the report.
                    Ok(_) => tracing::warn!(extension = %target.id, "Malformed overlay ignored"),
                    Err(error) if error.code == UNAVAILABLE => {
                        tracing::warn!(extension = %target.id, "Overlay unavailable; stored values shown");
                    }
                    Err(error) => return Err(error),
                }
            }
            Ok(None)
        })
    }
    fn validate_inventory_definition<'a>(
        &'a self,
        tx: &'a mut Tx,
        actor: &'a Actor,
        inventory: Uuid,
        definition: &'a Value,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let input = json!({"inventory":inventory,"definition":definition});
            self.required(tx, actor, "inventoryDefinition", input)
                .await
                .map(|_| ())
        })
    }
    fn prepare_version_restore<'a>(
        &'a self,
        tx: &'a mut Tx,
        actor: &'a Actor,
        process: Uuid,
    ) -> BoxFuture<'a, Result<Value>> {
        Box::pin(async move {
            let answers = self
                .required(tx, actor, "versionRestore", json!({"process":process}))
                .await?;
            Ok(Value::Object(answers.into_iter().collect()))
        })
    }
    /// Not a call: the restore must commit whether or not the service answers. The event
    /// is written in the same transaction and delivered afterwards.
    fn finish_version_restore<'a>(
        &'a self,
        tx: &'a mut Tx,
        actor: &'a Actor,
        process: Uuid,
        state: Value,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let Value::Object(states) = state else {
                return Err(Error::internal());
            };
            for (extension, state) in states {
                if !state.is_null() {
                    let payload = json!({"process":process,"state":state});
                    events::enqueue(tx, actor, &extension, VERSION_RESTORED, &payload).await?;
                }
            }
            Ok(())
        })
    }
}
