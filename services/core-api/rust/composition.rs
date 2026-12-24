//! The only place constructing concrete infrastructure and runtime state.
use crate::{
    error::{Error, Result},
    extension::{Extension, StartContext},
    infrastructure::{
        collaboration::Temporary, database, digest, extensions::Remote, identity::Identity,
        rate_limit,
    },
    protocol::Protocol,
};
use std::{sync::Arc, time::Instant};
use tokio::sync::{Mutex, Semaphore, watch};
#[derive(Clone)]
pub struct State {
    pub(crate) trusted_proxies: crate::infrastructure::proxies::TrustedProxies,
    pub(crate) workspace: Option<crate::application::workspace::Workspace>,
    pub(crate) identity: Option<Identity>,
    pub(crate) host: String,
    pub(crate) port: u16,
    pub origin: Option<String>,
    pub(crate) any_address: bool,
    pub(crate) protocol: Arc<Protocol>,
    pub web_root: Option<std::path::PathBuf>,
    pub production: bool,
    pub(crate) limits: Arc<Mutex<rate_limit::Fallback>>,
    pub streams: Arc<Semaphore>,
    pub shutdown: watch::Sender<bool>,
    pub(crate) extension_tasks: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
    /// Extension services behind the gateway; `None` when none is configured.
    pub(crate) remote: Option<Arc<Remote>>,
    /// Language of the screens before sign-in (`SCALENGI_DEFAULT_LANGUAGE`).
    pub(crate) default_locale: &'static str,
}
impl State {
    pub fn workspace(&self) -> bool {
        self.workspace.is_some() && self.identity.is_some() && self.origin.is_some()
    }
    pub(crate) fn service(&self) -> Result<&crate::application::workspace::Workspace> {
        self.workspace.as_ref().ok_or_else(Error::internal)
    }
    pub fn bind_address(&self) -> (&str, u16) {
        (&self.host, self.port)
    }
    pub async fn close(&self) {
        self.shutdown.send_replace(true);
        for task in self.extension_tasks.lock().await.drain(..) {
            let _ = task.await;
        }
        for extension in self.protocol.extensions() {
            extension.close().await;
        }
        if let Some(service) = &self.workspace {
            service.close().await;
        }
    }
    /// The workspace counters; standalone counters when the Core runs without a workspace.
    pub async fn limit(&self, key: String, max: u32) -> Result<()> {
        if let Some(counters) = self.temporary_counters() {
            return match counters.consume(&key, max, rate_limit::WINDOW).await {
                Ok(true) => Ok(()),
                _ => Err(Self::limited()),
            };
        }
        let allowed = self.limits.lock().await.consume(key, max, Instant::now());
        if allowed {
            Ok(())
        } else {
            Err(Self::limited())
        }
    }
    fn limited() -> Error {
        Error::new(429, "RATE_LIMITED")
    }
    fn temporary_counters(&self) -> Option<&Temporary> {
        self.workspace
            .as_ref()
            .map(|workspace| workspace.temporary())
    }
    /// Couples an account and a client address, so that one attacker cannot delay the real
    /// user. Hashed and normalized like the identity provider; no address is stored in clear
    /// next to an e-mail.
    pub(crate) fn login_subject(email: &str, client: &str) -> String {
        digest::sha256(format!("{}\n{client}", email.trim().to_lowercase()))
    }
    pub(crate) async fn login_blocked(&self, subject: &str) -> bool {
        let Some(counters) = self.temporary_counters() else {
            return false;
        };
        counters.login_blocked(subject).await.unwrap_or(false)
    }
    pub(crate) async fn record_login(&self, subject: &str, succeeded: bool) {
        let Some(counters) = self.temporary_counters() else {
            return;
        };
        let recorded = if succeeded {
            counters.clear_login_failures(subject).await
        } else {
            counters.record_login_failure(subject).await
        };
        if recorded.is_err() {
            tracing::warn!("Login protection capacity exhausted");
        }
    }
    pub async fn from_environment() -> Result<Self> {
        Self::with_extensions(Vec::new()).await
    }
    pub async fn with_extensions(extensions: Vec<Arc<dyn Extension>>) -> Result<Self> {
        let config = crate::config::Config::parse(|name| std::env::var(name).ok())?;
        let remote_ids: Vec<String> = config.extensions.iter().map(|e| e.id.clone()).collect();
        let protocol = Arc::new(Protocol::compose_with(extensions, &remote_ids)?);
        let production = config.production;
        let database_url = config.database_url;
        let identity_url = config.identity_url;
        let origin = config.origin;
        let workspace_configured =
            database_url.is_some() && identity_url.is_some() && origin.is_some();
        let pool = if let Some(url) = database_url {
            let pool = database::connect(&url).await?;
            database::ready(
                &pool,
                &protocol.extension_tables(),
                &protocol.extension_versions(),
            )
            .await?;
            Some(pool)
        } else {
            None
        };
        let temporary = Temporary::memory();
        let identity = identity_url
            .as_deref()
            .map(|url| Identity::new(url, production, protocol.clone()))
            .transpose()?;
        if let Some(i) = identity.as_ref() {
            i.ready().await?;
        }
        let shutdown = watch::channel(false).0;
        let mut extension_tasks = Vec::new();
        let (trusted_proxies, following) = crate::infrastructure::proxies::TrustedProxies::follow(
            config.trusted_proxies,
            config.proxy_names,
            shutdown.subscribe(),
        );
        extension_tasks.extend(following);
        for extension in protocol.extensions() {
            let context = StartContext {
                production,
                workspace_configured,
                shutdown: shutdown.subscribe(),
            };
            if let Some(task) = extension.start(context).await? {
                extension_tasks.push(task);
            }
        }
        let remote = if config.extensions.is_empty() {
            None
        } else {
            let remote = Arc::new(Remote::new(
                config.extensions,
                protocol.endpoints().clone(),
            )?);
            // One attempt before serving; the watcher keeps retrying an absent extension.
            remote.refresh().await;
            extension_tasks.push(remote.clone().watch(shutdown.subscribe()));
            protocol.attach(Arc::new(
                crate::application::remote_hooks::RemoteHooks::new(remote.clone()),
            ));
            Some(remote)
        };
        let releases = Arc::new(crate::application::releases::Releases::new(
            config.releases,
            production,
        )?);
        let connectors = Arc::new(crate::application::inventory_sources::Connectors::new(
            config.odata_local,
            config.connector_key.as_deref(),
        )?);
        let workspace = pool.map(|p| {
            crate::application::workspace::Workspace::new(p, protocol.clone(), temporary, releases)
                .with_connectors(connectors.clone())
                .with_branding_organization(config.branding_organization)
                .with_storage_limit(config.storage_limit)
                .with_default_locale(config.default_locale)
        });
        if let Some(service) = workspace.clone() {
            // Inventory source runs, woken by a manual request or every 15 s.
            let mut stop = shutdown.subscribe();
            extension_tasks.push(tokio::spawn(async move {
                loop {
                    if service.run_sources().await.is_err() {
                        tracing::warn!("Inventory source runs deferred");
                    }
                    tokio::select! {
                        _ = connectors.wake.notified() => {}
                        _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => {}
                        _ = stop.changed() => return,
                    }
                }
            }));
        }
        // Release check: only with sessions to show it to.
        if workspace_configured
            && let Some(task) = workspace
                .as_ref()
                .and_then(|service| service.watch_releases(shutdown.subscribe()))
        {
            extension_tasks.push(task);
        }
        if workspace_configured && let Some(service) = workspace.as_ref() {
            extension_tasks.push(service.watch_audit_retention(shutdown.subscribe()));
            extension_tasks.push(service.watch_audit_chain(shutdown.subscribe()));
        }
        if let (Some(remote), Some(service)) = (remote.clone(), workspace.clone()) {
            let mut stop = shutdown.subscribe();
            let wake = service.events();
            extension_tasks.push(tokio::spawn(async move {
                loop {
                    if service.deliver_events(&remote).await.is_err() {
                        tracing::warn!("Extension event delivery deferred");
                    }
                    tokio::select! {
                        _ = wake.notified() => {}
                        _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => {}
                        _ = stop.changed() => return,
                    }
                }
            }));
        }
        let web_root = config.web_root;
        Ok(Self {
            remote,
            trusted_proxies,
            workspace,
            identity,
            origin,
            any_address: config.any_address,
            host: config.host,
            port: config.port,
            protocol,
            web_root,
            production,
            limits: Arc::new(Mutex::new(rate_limit::Fallback::new(Instant::now()))),
            streams: Arc::new(Semaphore::new(200)),
            shutdown,
            extension_tasks: Arc::new(Mutex::new(extension_tasks)),
            default_locale: config.default_locale,
        })
    }
}

/// Runtime state of a standalone extension service (ADR 0031).
#[derive(Clone)]
pub struct Service {
    host: crate::application::extension_host::Host,
    extension: Arc<dyn Extension>,
    id: Arc<str>,
    secret: Arc<str>,
    discovery: Arc<str>,
    nonces: Arc<crate::extension_wire::Nonces>,
    bind: (String, u16),
    pub shutdown: watch::Sender<bool>,
    tasks: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
}
impl Service {
    pub(crate) fn host(&self) -> &crate::application::extension_host::Host {
        &self.host
    }
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
    pub(crate) fn secret(&self) -> &str {
        &self.secret
    }
    pub(crate) fn web_root(&self) -> Option<std::path::PathBuf> {
        self.extension.web_root()
    }
    pub(crate) fn discovery(&self) -> &str {
        &self.discovery
    }
    pub(crate) fn nonces(&self) -> &crate::extension_wire::Nonces {
        &self.nonces
    }
    pub fn bind_address(&self) -> (&str, u16) {
        (&self.bind.0, self.bind.1)
    }
    pub async fn close(&self) {
        self.shutdown.send_replace(true);
        for task in self.tasks.lock().await.drain(..) {
            let _ = task.await;
        }
        self.extension.close().await;
        self.host.close().await;
    }
    /// What the Core reads at discovery: contract version, manifest and transport budgets.
    fn describe(extension: &dyn Extension) -> Result<(String, String)> {
        use crate::extension_wire::{CONTRACT, Discovery, RouteBudget};
        let manifest: serde_json::Value = serde_json::from_str(extension.manifest())?;
        let id = crate::protocol::string(&manifest, "id")?.to_owned();
        let mut budgets = Vec::new();
        for route in manifest["routes"].as_array().ok_or_else(Error::internal)? {
            let path = crate::protocol::string(route, "path")?;
            let method = crate::protocol::string(route, "method")?;
            if let Some(budget) = extension.network_budget(path, &method.to_ascii_uppercase()) {
                budgets.push(RouteBudget {
                    path: path.to_owned(),
                    method: method.to_owned(),
                    key: budget.key.to_owned(),
                    maximum: budget.maximum,
                });
            }
        }
        let discovery = serde_json::to_string(&Discovery {
            contract: CONTRACT,
            manifest,
            budgets,
        })?;
        Ok((id, discovery))
    }
    pub async fn from_environment(extension: Arc<dyn Extension>) -> Result<Self> {
        let config = crate::config::ServiceConfig::parse(|name| std::env::var(name).ok())?;
        let (id, discovery) = Self::describe(extension.as_ref())?;
        let protocol = Arc::new(Protocol::compose(vec![extension.clone()])?);
        let pool = database::connect(&config.database_url).await?;
        let host = crate::application::extension_host::Host::new(pool, protocol, &id);
        host.ready().await?;
        let shutdown = watch::channel(false).0;
        let mut tasks = Vec::new();
        let context = StartContext {
            production: config.production,
            workspace_configured: true,
            shutdown: shutdown.subscribe(),
        };
        if let Some(task) = extension.start(context).await? {
            tasks.push(task);
        }
        Ok(Self {
            host,
            extension,
            id: id.into(),
            secret: config.secret.into(),
            discovery: discovery.into(),
            nonces: Arc::default(),
            bind: (config.host, config.port),
            shutdown,
            tasks: Arc::new(Mutex::new(tasks)),
        })
    }
}
