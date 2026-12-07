//! Contract between the Core and separately compiled extensions (ADR 0031).
//!
//! An extension declares its routes and never receives a router: the Core applies
//! session, CSRF, budgets and module checks to every declared route.
use crate::{
    application::request::Target,
    error::{Error, Result},
    infrastructure::database::Tx,
    modules::authorization::public::Actor,
    protocol::Protocol,
};
use futures_util::future::BoxFuture;
use serde::Deserialize;
use serde_json::Value;
use tokio::{sync::watch, task::JoinHandle};
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionRoute {
    pub path: String,
    pub method: String,
    pub operation: String,
    /// `workspace`: human session. `machine`: bearer credential checked by the extension.
    pub kind: String,
    pub input: Option<String>,
    pub response: String,
    pub writes: bool,
    /// Serializes with every scoped request of the organization.
    pub exclusive: bool,
    pub modules: Vec<String>,
    pub secret_length: Option<usize>,
    pub body_limit: Option<usize>,
    pub realm: Option<String>,
}

/// Interface of an extension, loaded by the shell at run time from `/extensions/<id>/`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebBundle {
    /// ES module, relative to the bundle root.
    pub entry: String,
    pub style: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionManifest {
    pub id: String,
    pub title: String,
    /// Short name of the organization switch; the title when absent.
    #[serde(default)]
    pub label: Option<String>,
    /// One sentence shown next to the organization switch of the module.
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub web: Option<WebBundle>,
    pub version: String,
    pub depends_on: Vec<String>,
    pub tables: Vec<String>,
    pub routes: Vec<ExtensionRoute>,
    /// Extension points the extension answers when it runs as a service (see `Hooks`).
    #[serde(default)]
    pub hooks: Vec<String>,
    /// Permissions the extension checks (ADR 0032), offered in the access role matrix.
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub migrations: Vec<crate::infrastructure::migrations::Entry>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Budget {
    pub key: &'static str,
    pub maximum: u32,
}

/// A request already authenticated, authorized and scoped to its organization.
pub struct Call<'a> {
    pub protocol: &'a Protocol,
    pub tx: &'a mut Tx,
    pub actor: &'a Actor,
    pub operation: &'a str,
    pub target: Target,
    pub input: Value,
    pub query: Value,
}

/// Values an extension lays over Inventory objects, and what it reports about them.
/// The Core computes pages itself: an extension never rebuilds them.
pub struct Overlay {
    /// `{objectId: {attributeKey: number | null}}`
    pub values: Value,
    /// Reported as `liveValues` in the response: counts of bound and unavailable values.
    pub summary: Value,
}

pub struct StartContext {
    pub production: bool,
    /// PostgreSQL, identity and the public origin are all configured.
    pub workspace_configured: bool,
    pub shutdown: watch::Receiver<bool>,
}

fn ready<T: Send + 'static>(value: T) -> BoxFuture<'static, Result<T>> {
    Box::pin(async move { Ok(value) })
}

/// Points where an extension takes part in a Core use case. In process they run inside the
/// Core transaction; behind the gateway they are calls and durable events (ADR 0031).
pub trait Hooks: Send + Sync + 'static {
    fn prepare_version_restore<'a>(
        &'a self,
        _tx: &'a mut Tx,
        _actor: &'a Actor,
        _process: Uuid,
    ) -> BoxFuture<'a, Result<Value>> {
        ready(Value::Null)
    }
    fn finish_version_restore<'a>(
        &'a self,
        _tx: &'a mut Tx,
        _actor: &'a Actor,
        _process: Uuid,
        _state: Value,
    ) -> BoxFuture<'a, Result<()>> {
        ready(())
    }
    fn validate_inventory_definition<'a>(
        &'a self,
        _tx: &'a mut Tx,
        _actor: &'a Actor,
        _inventory: Uuid,
        _definition: &'a Value,
    ) -> BoxFuture<'a, Result<()>> {
        ready(())
    }
    /// `selection`: objects to limit the values to; `None` for a whole inventory, which is
    /// what the Core asks since inventory reports were removed.
    fn inventory_overlay<'a>(
        &'a self,
        _tx: &'a mut Tx,
        _actor: &'a Actor,
        _inventory: Uuid,
        _selection: Option<&'a [String]>,
    ) -> BoxFuture<'a, Result<Option<Overlay>>> {
        ready(None)
    }
    /// Records an event delivered at least once. `false`: already applied, nothing to do.
    fn accept_event<'a>(
        &'a self,
        _tx: &'a mut Tx,
        _actor: &'a Actor,
        _event: Uuid,
    ) -> BoxFuture<'a, Result<bool>> {
        ready(true)
    }
}

pub trait Extension: Hooks {
    /// JSON description of the extension: identity, dependencies, tables and routes.
    fn manifest(&self) -> &'static str;
    /// JSON Schemas referenced by the routes, generated from the published contracts.
    fn schemas(&self) -> &'static str;
    /// SQL of each migration declared by the manifest, in the same order.
    fn migrations(&self) -> &'static [&'static str] {
        &[]
    }
    fn execute<'a>(&'a self, call: Call<'a>) -> BoxFuture<'a, Result<Value>>;

    fn machine<'a>(
        &'a self,
        _tx: &'a mut Tx,
        _operation: &'a str,
        _secret: &'a str,
        _input: Value,
    ) -> BoxFuture<'a, Result<Value>> {
        Box::pin(async { Err(Error::new(404, "NOT_FOUND")) })
    }
    /// Overrides the default transport budget of the extension's own paths.
    fn network_budget(&self, _path: &str, _method: &str) -> Option<Budget> {
        None
    }
    /// Directory holding the built interface declared by the manifest, when it is installed.
    fn web_root(&self) -> Option<std::path::PathBuf> {
        None
    }
    /// Validates private configuration and starts optional background work.
    fn start(&self, _context: StartContext) -> BoxFuture<'_, Result<Option<JoinHandle<()>>>> {
        ready(None)
    }
    fn close(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}
