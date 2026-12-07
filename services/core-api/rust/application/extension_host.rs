//! Application boundary of an extension service: the same scope, module check,
//! contract validation and commit-before-response as the Core applies in process (ADR 0031).
use super::request::Target;
use crate::{
    error::{Error, Result},
    extension::{Call, Extension, ExtensionRoute},
    infrastructure::database as db,
    modules::{authorization::public as auth, organization::public as org},
    protocol::Protocol,
};
use serde_json::Value;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone)]
pub(crate) struct Host {
    pool: db::PgPool,
    protocol: Arc<Protocol>,
    /// Dedicated SQL principal of the service, limited to its tables and the Core reads it needs.
    role: Arc<str>,
}

/// A machine route authenticates its own credential: no human session or organization.
pub(crate) async fn machine(
    pool: &db::PgPool,
    protocol: &Protocol,
    route: &'static ExtensionRoute,
    secret: &str,
    input: Value,
) -> Result<Value> {
    let schema = route.input.as_deref().ok_or_else(Error::internal)?;
    let input = protocol.input(schema, input)?;
    let extension = protocol.extension(route)?;
    let mut tx = db::begin(pool, Uuid::nil(), None).await?;
    let mut result = extension
        .machine(&mut tx, &route.operation, secret, input)
        .await?;
    protocol.response(&route.operation, &mut result)?;
    tx.commit().await?;
    Ok(result)
}

impl Host {
    pub fn new(pool: db::PgPool, protocol: Arc<Protocol>, id: &str) -> Self {
        Self {
            pool,
            protocol,
            role: format!("scalengi_{}", id.replace('-', "_")).into(),
        }
    }
    pub async fn ready(&self) -> Result<()> {
        db::ready_as(
            &self.pool,
            &self.role,
            &self.protocol.extension_tables(),
            &self.protocol.extension_versions(),
        )
        .await
    }
    pub async fn close(&self) {
        self.pool.close().await;
    }
    fn route(&self, operation: &str, kind: &str) -> Result<&'static ExtensionRoute> {
        self.protocol
            .extension_routes()
            .find(|route| route.operation == operation && route.kind == kind)
            .ok_or(Error::new(404, "NOT_FOUND"))
    }
    /// The signed context only names the caller: membership is read again here, under RLS.
    pub async fn call(
        &self,
        user: Uuid,
        organization: Uuid,
        operation: &str,
        target: Target,
        input: Value,
        query: Value,
    ) -> Result<Value> {
        let route = self.route(operation, "workspace")?;
        let extension: &Arc<dyn Extension> = self.protocol.extension(route)?;
        let (mut tx, actor) = auth::scoped_user(
            &self.pool,
            user,
            organization,
            route.writes && route.exclusive,
        )
        .await?;
        if !route.modules.is_empty() {
            let modules = org::modules(&mut tx, &actor).await?;
            if route
                .modules
                .iter()
                .any(|key| modules[key.as_str()] != true)
            {
                return Err(Error::new(403, "MODULE_DISABLED"));
            }
        }
        let mut value = extension
            .execute(Call {
                protocol: &self.protocol,
                tx: &mut tx,
                actor: &actor,
                operation: &route.operation,
                target,
                input: crate::protocol::normalize(&input)?,
                query,
            })
            .await?;
        self.protocol.response(&route.operation, &mut value)?;
        tx.commit().await?;
        Ok(value)
    }
    /// Extension points called by a Core use case, and events it left behind.
    pub async fn hook(
        &self,
        user: Uuid,
        organization: Uuid,
        hook: &str,
        input: Value,
    ) -> Result<Value> {
        let extension = self
            .protocol
            .extensions()
            .next()
            .ok_or_else(Error::internal)?;
        let declared = self
            .protocol
            .manifests()
            .any(|manifest| manifest.hooks.iter().any(|name| name == hook));
        if hook == super::remote_hooks::VERSION_RESTORED {
            // Delivered after the Core committed: nothing holds the organization any more.
            let (mut tx, actor) = auth::scoped_user(&self.pool, user, organization, true).await?;
            if extension
                .accept_event(&mut tx, &actor, auth::uuid(&input["event"])?)
                .await?
            {
                extension
                    .finish_version_restore(
                        &mut tx,
                        &actor,
                        auth::uuid(&input["process"])?,
                        input["state"].clone(),
                    )
                    .await?;
            }
            tx.commit().await?;
            return Ok(serde_json::json!({}));
        }
        if !declared {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        // The calling use case holds the organization lock: this scope must not wait for it.
        let (mut tx, actor) = auth::nested_user(&self.pool, user, organization).await?;
        let answer = match hook {
            "inventoryOverlay" => {
                let selection: Option<Vec<String>> = match &input["selection"] {
                    Value::Null => None,
                    value => Some(serde_json::from_value(value.clone())?),
                };
                extension
                    .inventory_overlay(
                        &mut tx,
                        &actor,
                        auth::uuid(&input["inventory"])?,
                        selection.as_deref(),
                    )
                    .await?
                    .map_or(Value::Null, |overlay| {
                        serde_json::json!({"values":overlay.values,"summary":overlay.summary})
                    })
            }
            "inventoryDefinition" => {
                extension
                    .validate_inventory_definition(
                        &mut tx,
                        &actor,
                        auth::uuid(&input["inventory"])?,
                        &input["definition"],
                    )
                    .await?;
                serde_json::json!({})
            }
            "versionRestore" => {
                extension
                    .prepare_version_restore(&mut tx, &actor, auth::uuid(&input["process"])?)
                    .await?
            }
            _ => return Err(Error::new(404, "NOT_FOUND")),
        };
        tx.commit().await?;
        Ok(answer)
    }
    pub async fn machine(&self, operation: &str, secret: &str, input: Value) -> Result<Value> {
        let route = self.route(operation, "machine")?;
        if route
            .secret_length
            .is_some_and(|length| secret.len() != length)
        {
            return Err(Error::new(401, "UNAUTHORIZED"));
        }
        machine(&self.pool, &self.protocol, route, secret, input).await
    }
}
