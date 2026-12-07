//! Core side of the extension protocol: discovery with retry and signed calls (ADR 0031).
//!
//! An absent, unreachable or refused extension never stops the Core: its known
//! routes answer `503 EXTENSION_UNAVAILABLE`, everything else keeps working.
use crate::{
    error::{Error, Result},
    extension::{Budget, ExtensionManifest, ExtensionRoute},
    extension_wire::{self as wire, Context, Discovery, Purpose},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::{sync::watch, task::JoinHandle};
use uuid::Uuid;

const MAXIMUM_RESPONSE: usize = 8_000_000;
const MAXIMUM_MANIFEST: usize = 1_000_000;
const MAXIMUM_ASSET: usize = 5_000_000;

/// Interface files by extension, version and path.
type AssetCache = std::collections::HashMap<(usize, String, String), Arc<Vec<u8>>>;

pub struct Configured {
    pub id: String,
    pub url: reqwest::Url,
    pub secret: String,
}

pub(crate) struct Discovered {
    pub manifest: ExtensionManifest,
    budgets: Vec<(String, String, Budget)>,
}

struct Link {
    id: String,
    url: reqwest::Url,
    secret: String,
    discovered: RwLock<Option<Arc<Discovered>>>,
}

pub(crate) struct Remote {
    client: reqwest::Client,
    links: Vec<Link>,
    /// Endpoints of the Core and of the extensions composed in process: never overridden.
    reserved: HashSet<(String, String)>,
    /// Interface files already fetched.
    assets: std::sync::Mutex<AssetCache>,
}

struct Outbound<'a> {
    purpose: Purpose,
    path: &'a str,
    request_id: &'a str,
    user: Option<Uuid>,
    organization: Option<Uuid>,
    /// Shorter than the client default when the caller holds a transaction open.
    timeout: Option<Duration>,
}

/// An extension configured behind the gateway, seen from one extension point.
pub(crate) struct HookTarget {
    pub index: usize,
    pub id: String,
    /// `None` while the extension has never been discovered: nothing is known about it.
    pub declared: Option<bool>,
}

/// A request path resolved to one declared route of a discovered extension.
pub(crate) struct Matched {
    link: usize,
    discovered: Arc<Discovered>,
    route: usize,
}

impl Matched {
    pub fn route(&self) -> &ExtensionRoute {
        &self.discovered.manifest.routes[self.route]
    }
}

fn budget_key(key: &str) -> Option<&'static str> {
    ["read", "write", "ingestion", "live"]
        .into_iter()
        .find(|known| *known == key)
}

fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (1..=32).contains(&bytes.len())
        && bytes[0].is_ascii_lowercase()
        && bytes
            .iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// Fails closed: one wrong declaration refuses the whole extension.
fn accept(
    id: &str,
    discovery: Discovery,
    reserved: &HashSet<(String, String)>,
    others: &HashSet<(String, String)>,
) -> std::result::Result<Discovered, &'static str> {
    if discovery.contract != wire::CONTRACT {
        return Err("incompatible contract version");
    }
    let manifest: ExtensionManifest =
        serde_json::from_value(discovery.manifest).map_err(|_| "malformed manifest")?;
    if manifest.id != id || !valid_id(&manifest.id) {
        return Err("identifier differs from the configured one");
    }
    if manifest
        .depends_on
        .iter()
        .any(|dependency| !crate::editions::compiled(dependency))
    {
        return Err("missing dependency");
    }
    let mut endpoints = HashSet::new();
    let mut operations = HashSet::new();
    for route in &manifest.routes {
        let endpoint = (route.path.clone(), route.method.clone());
        let segments_are_plain = route.path.split('/').skip(1).all(|segment| {
            !segment.is_empty()
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'{' | b'}'))
        });
        if !["workspace", "machine"].contains(&route.kind.as_str())
            || !["get", "post", "put", "delete", "patch"].contains(&route.method.as_str())
            || !route.path.starts_with("/api/v1/")
            || !segments_are_plain
            || route.body_limit.is_some_and(|limit| limit > 5_100_000)
        {
            return Err("malformed route");
        }
        // A human route must be switchable per organization through its own module.
        if route.kind == "workspace" && !route.modules.iter().any(|module| module == id) {
            return Err("route outside the extension module");
        }
        if reserved.contains(&endpoint)
            || others.contains(&endpoint)
            || !endpoints.insert(endpoint)
            || !operations.insert(route.operation.clone())
        {
            return Err("conflicting route");
        }
    }
    if let Some(web) = &manifest.web
        && (wire::asset(&web.entry).is_none()
            || web
                .style
                .as_ref()
                .is_some_and(|style| wire::asset(style).is_none()))
    {
        return Err("malformed interface bundle");
    }
    let mut budgets = Vec::new();
    for budget in discovery.budgets {
        let key = budget_key(&budget.key).ok_or("unknown budget")?;
        if !endpoints.contains(&(budget.path.clone(), budget.method.clone()))
            || !(1..=3000).contains(&budget.maximum)
        {
            return Err("malformed budget");
        }
        budgets.push((
            budget.path,
            budget.method,
            Budget {
                key,
                maximum: budget.maximum,
            },
        ));
    }
    Ok(Discovered { manifest, budgets })
}

impl Remote {
    pub fn new(configured: Vec<Configured>, reserved: HashSet<(String, String)>) -> Result<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(9))
            .connect_timeout(Duration::from_secs(2))
            .redirect(reqwest::redirect::Policy::none())
            // The private network is addressed directly, never through an outbound proxy.
            .no_proxy()
            .build()
            .map_err(|_| Error::internal())?;
        Ok(Self {
            client,
            links: configured
                .into_iter()
                .map(|item| Link {
                    id: item.id,
                    url: item.url,
                    secret: item.secret,
                    discovered: RwLock::new(None),
                })
                .collect(),
            reserved,
            assets: std::sync::Mutex::default(),
        })
    }

    fn discovered(&self, link: &Link) -> Option<Arc<Discovered>> {
        link.discovered.read().ok()?.clone()
    }

    fn context(
        link: &Link,
        purpose: Purpose,
        request_id: &str,
        user: Option<Uuid>,
        organization: Option<Uuid>,
        body: &[u8],
    ) -> Result<String> {
        wire::sign(
            &link.secret,
            &Context {
                contract: wire::CONTRACT,
                extension: link.id.clone(),
                purpose,
                request_id: request_id.to_owned(),
                nonce: Uuid::new_v4(),
                expires: wire::now() + wire::LIFETIME,
                user,
                organization,
                body: crate::infrastructure::digest::sha256(body),
            },
        )
    }

    async fn fetch(&self, link: &Link) -> Option<Discovery> {
        let url = link.url.join("internal/v1/manifest").ok()?;
        let request_id = Uuid::new_v4().to_string();
        let context = Self::context(link, Purpose::Manifest, &request_id, None, None, b"").ok()?;
        let response = self
            .client
            .get(url)
            .timeout(Duration::from_secs(3))
            .header(wire::HEADER, context)
            .send()
            .await
            .ok()?;
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|length| length > MAXIMUM_MANIFEST as u64)
        {
            return None;
        }
        let bytes = response.bytes().await.ok()?;
        if bytes.len() > MAXIMUM_MANIFEST {
            return None;
        }
        serde_json::from_slice(&bytes).ok()
    }

    /// Returns whether every configured extension is currently discovered.
    pub async fn refresh(&self) -> bool {
        let mut complete = true;
        for (index, link) in self.links.iter().enumerate() {
            let Some(discovery) = self.fetch(link).await else {
                // Keep the last manifest: its routes answer 503 instead of disappearing.
                complete = false;
                continue;
            };
            let others: HashSet<(String, String)> = self
                .links
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != index)
                .filter_map(|(_, other)| self.discovered(other))
                .flat_map(|found| {
                    found
                        .manifest
                        .routes
                        .iter()
                        .map(|route| (route.path.clone(), route.method.clone()))
                        .collect::<Vec<_>>()
                })
                .collect();
            let accepted = accept(&link.id, discovery, &self.reserved, &others);
            let known = self.discovered(link).is_some();
            let Ok(mut slot) = link.discovered.write() else {
                complete = false;
                continue;
            };
            match accepted {
                Ok(found) => {
                    if !known {
                        tracing::info!(extension = %link.id, version = %found.manifest.version, "Extension discovered");
                    }
                    *slot = Some(Arc::new(found));
                }
                Err(reason) => {
                    tracing::error!(extension = %link.id, reason, "Extension refused");
                    *slot = None;
                    complete = false;
                }
            }
        }
        complete
    }

    pub fn watch(self: Arc<Self>, mut shutdown: watch::Receiver<bool>) -> JoinHandle<()> {
        tokio::spawn(async move {
            loop {
                let delay = if self.refresh().await { 30 } else { 3 };
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(delay)) => {}
                    _ = shutdown.changed() => return,
                }
            }
        })
    }

    /// `method` as received by HTTP, any case.
    pub fn route(&self, method: &str, path: &str) -> Option<Matched> {
        let method = method.to_ascii_lowercase();
        self.links.iter().enumerate().find_map(|(link, item)| {
            let discovered = self.discovered(item)?;
            let route = discovered
                .manifest
                .routes
                .iter()
                .position(|route| route.method == method && wire::matches(&route.path, path))?;
            Some(Matched {
                link,
                discovered,
                route,
            })
        })
    }

    pub fn network_budget(&self, path: &str, method: &str) -> Option<Budget> {
        let method = method.to_ascii_lowercase();
        self.links.iter().find_map(|link| {
            self.discovered(link)?
                .budgets
                .iter()
                .find(|(pattern, verb, _)| *verb == method && wire::matches(pattern, path))
                .map(|(_, _, budget)| Budget {
                    key: budget.key,
                    maximum: budget.maximum,
                })
        })
    }

    /// Identifier, title and version of each discovered extension.
    pub fn announced(&self) -> Vec<(String, String, String)> {
        self.links
            .iter()
            .filter_map(|link| self.discovered(link))
            .map(|found| {
                (
                    found.manifest.id.clone(),
                    found.manifest.title.clone(),
                    found.manifest.version.clone(),
                )
            })
            .collect()
    }

    /// Identifier, switch name, description and interface of every configured extension.
    /// One that was never discovered is still listed: its module switch must be offered.
    pub fn described(&self) -> Vec<(String, String, String, Option<crate::extension::WebBundle>)> {
        self.links
            .iter()
            .map(|link| match self.discovered(link) {
                Some(found) => (
                    link.id.clone(),
                    found
                        .manifest
                        .label
                        .clone()
                        .unwrap_or_else(|| found.manifest.title.clone()),
                    found.manifest.description.clone(),
                    found.manifest.web.clone(),
                ),
                None => (link.id.clone(), link.id.clone(), String::new(), None),
            })
            .collect()
    }

    /// A file of the interface of a discovered extension. Kept in memory per version:
    /// the browser never reaches the service, and a page load costs it nothing.
    pub async fn asset(&self, id: &str, path: &str) -> Result<Arc<Vec<u8>>> {
        let missing = || Error::new(404, "NOT_FOUND");
        let unavailable = || Error::new(503, wire::UNAVAILABLE);
        let index = self.index_of(id).ok_or_else(missing)?;
        let link = &self.links[index];
        let found = self.discovered(link).ok_or_else(unavailable)?;
        if found.manifest.web.is_none() || wire::asset(path).is_none() {
            return Err(missing());
        }
        let key = (index, found.manifest.version.clone(), path.to_owned());
        if let Some(bytes) = self
            .assets
            .lock()
            .ok()
            .and_then(|cache| cache.get(&key).cloned())
        {
            return Ok(bytes);
        }
        let url = link
            .url
            .join(&format!("internal/v1/web/{path}"))
            .map_err(|_| missing())?;
        let request_id = Uuid::new_v4().to_string();
        let context = Self::context(link, Purpose::Manifest, &request_id, None, None, b"")?;
        let response = self
            .client
            .get(url)
            .timeout(Duration::from_secs(5))
            .header(wire::HEADER, context)
            .send()
            .await
            .map_err(|_| unavailable())?;
        if response.status().as_u16() == 404 {
            return Err(missing());
        }
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|length| length > MAXIMUM_ASSET as u64)
        {
            return Err(unavailable());
        }
        let bytes = response.bytes().await.map_err(|_| unavailable())?;
        if bytes.len() > MAXIMUM_ASSET {
            return Err(unavailable());
        }
        let bytes = Arc::new(bytes.to_vec());
        if let Ok(mut cache) = self.assets.lock() {
            // Another version or too many files: start over rather than grow without bound.
            if cache.len() >= 200
                || cache
                    .keys()
                    .any(|(i, version, _)| *i == index && *version != key.1)
            {
                cache.retain(|(i, _, _), _| *i != index);
            }
            cache.insert(key, bytes.clone());
        }
        Ok(bytes)
    }

    pub fn hook_targets(&self, hook: &str) -> Vec<HookTarget> {
        self.links
            .iter()
            .enumerate()
            .map(|(index, link)| HookTarget {
                index,
                id: link.id.clone(),
                declared: self
                    .discovered(link)
                    .map(|found| found.manifest.hooks.iter().any(|name| name == hook)),
            })
            .collect()
    }

    pub fn index_of(&self, id: &str) -> Option<usize> {
        self.links.iter().position(|link| link.id == id)
    }

    /// Calls an extension point, or delivers an event, on behalf of `user` in `organization`.
    pub async fn hook(
        &self,
        index: usize,
        hook: &str,
        user: Uuid,
        organization: Uuid,
        input: Value,
        timeout: Duration,
    ) -> Result<Value> {
        let link = self.links.get(index).ok_or_else(Error::internal)?;
        let body = wire::HookBody {
            hook: hook.to_owned(),
            input,
        };
        self.post(
            link,
            Outbound {
                purpose: Purpose::Hook,
                path: "internal/v1/hook",
                request_id: &Uuid::new_v4().to_string(),
                user: Some(user),
                organization: Some(organization),
                timeout: Some(timeout),
            },
            &body,
        )
        .await
    }

    /// Forwards one admitted request. The body is bound to the signature.
    pub async fn call(
        &self,
        matched: &Matched,
        request_id: &str,
        user: Option<Uuid>,
        organization: Option<Uuid>,
        body: &impl Serialize,
    ) -> Result<Value> {
        let link = self.links.get(matched.link).ok_or_else(Error::internal)?;
        let (purpose, path) = if matched.route().kind == "machine" {
            (Purpose::Machine, "internal/v1/machine")
        } else {
            (Purpose::Call, "internal/v1/call")
        };
        self.post(
            link,
            Outbound {
                purpose,
                path,
                request_id,
                user,
                organization,
                timeout: None,
            },
            body,
        )
        .await
    }

    async fn post(&self, link: &Link, call: Outbound<'_>, body: &impl Serialize) -> Result<Value> {
        let Outbound {
            purpose,
            path,
            request_id,
            user,
            organization,
            timeout,
        } = call;
        let unavailable = || Error::new(503, wire::UNAVAILABLE);
        let bytes = serde_json::to_vec(body)?;
        let context = Self::context(link, purpose, request_id, user, organization, &bytes)?;
        let mut request = self
            .client
            .post(link.url.join(path).map_err(|_| unavailable())?)
            .header(wire::HEADER, context)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(bytes);
        if let Some(timeout) = timeout {
            request = request.timeout(timeout);
        }
        let response = request.send().await.map_err(|_| unavailable())?;
        let status = response.status().as_u16();
        if response
            .content_length()
            .is_some_and(|length| length > MAXIMUM_RESPONSE as u64)
        {
            return Err(unavailable());
        }
        let bytes = response.bytes().await.map_err(|_| unavailable())?;
        if bytes.len() > MAXIMUM_RESPONSE {
            return Err(unavailable());
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
        if status == 200 {
            return Ok(value);
        }
        let code = value["error"].as_str().ok_or_else(unavailable)?;
        if code == wire::REJECTED {
            // A wrong shared secret or clock: an operator fault, never a user's logout.
            tracing::error!(extension = %link.id, "Extension refused the Core context");
            return Err(unavailable());
        }
        if !(400..=599).contains(&status) {
            return Err(unavailable());
        }
        Err(Error::new(status, wire::code(code)))
    }
}

#[cfg(test)]
mod tests {
    use super::{Configured, Discovery, HashSet, Remote, Value, accept, wire};
    use serde_json::json;

    fn discovery(routes: Value, budgets: Value) -> std::result::Result<Discovery, String> {
        serde_json::from_value(json!({
            "contract": wire::CONTRACT,
            "manifest": {
                "id": "sample", "title": "Sample", "version": "1.0.0",
                "dependsOn": [], "tables": [], "routes": routes
            },
            "budgets": budgets
        }))
        .map_err(|error| error.to_string())
    }

    fn route(path: &str, method: &str, operation: &str, kind: &str, modules: Value) -> Value {
        json!({
            "path": path, "method": method, "operation": operation, "kind": kind,
            "input": null, "response": "ok", "writes": false, "exclusive": false,
            "modules": modules
        })
    }

    #[test]
    fn discovery_fails_closed_on_any_wrong_declaration() -> std::result::Result<(), String> {
        let none = HashSet::new();
        let valid = || {
            route(
                "/api/v1/samples/{id}",
                "get",
                "Sample",
                "workspace",
                json!(["sample"]),
            )
        };
        let found = accept(
            "sample",
            discovery(
                json!([valid()]),
                json!([{"path":"/api/v1/samples/{id}","method":"get","key":"read","maximum":600}]),
            )?,
            &none,
            &none,
        )?;
        assert_eq!(found.manifest.routes.len(), 1);
        assert_eq!(found.budgets[0].2.key, "read");

        let reserved: HashSet<_> = [("/api/v1/samples/{id}".to_owned(), "get".to_owned())].into();
        let refused = |id: &str,
                       routes: Value,
                       budgets: Value,
                       reserved: &HashSet<(String, String)>,
                       others: &HashSet<(String, String)>|
         -> std::result::Result<bool, String> {
            Ok(accept(id, discovery(routes, budgets)?, reserved, others).is_err())
        };
        // Configured under another identifier, or shadowing the Core or another extension.
        assert!(refused("other", json!([valid()]), json!([]), &none, &none)?);
        assert!(refused(
            "sample",
            json!([valid()]),
            json!([]),
            &reserved,
            &none
        )?);
        assert!(refused(
            "sample",
            json!([valid()]),
            json!([]),
            &none,
            &reserved
        )?);
        for routes in [
            json!([valid(), valid()]),
            json!([route(
                "/api/auth/login",
                "post",
                "Login",
                "workspace",
                json!(["sample"])
            )]),
            json!([route(
                "/api/v1/samples/../x",
                "get",
                "Up",
                "workspace",
                json!(["sample"])
            )]),
            json!([route(
                "/api/v1/samples",
                "get",
                "Open",
                "public",
                json!(["sample"])
            )]),
            json!([route(
                "/api/v1/samples",
                "head",
                "Head",
                "workspace",
                json!(["sample"])
            )]),
            // A human route that no organization could switch off.
            json!([route(
                "/api/v1/samples",
                "get",
                "Free",
                "workspace",
                json!([])
            )]),
            json!([route(
                "/api/v1/samples",
                "get",
                "Free",
                "workspace",
                json!(["inventory"])
            )]),
        ] {
            assert!(refused("sample", routes, json!([]), &none, &none)?);
        }
        for budgets in [
            json!([{"path":"/api/v1/samples/{id}","method":"get","key":"login","maximum":10}]),
            json!([{"path":"/api/v1/elsewhere","method":"get","key":"read","maximum":10}]),
            json!([{"path":"/api/v1/samples/{id}","method":"get","key":"read","maximum":0}]),
        ] {
            assert!(refused("sample", json!([valid()]), budgets, &none, &none)?);
        }
        let mut wrong_contract = discovery(json!([valid()]), json!([]))?;
        wrong_contract.contract += 1;
        assert!(accept("sample", wrong_contract, &none, &none).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn an_unreachable_extension_leaves_the_core_usable() -> std::result::Result<(), String> {
        let remote = Remote::new(
            vec![Configured {
                id: "sample".into(),
                // Port 9 (discard) on loopback: refused immediately.
                url: reqwest::Url::parse("http://127.0.0.1:9/").map_err(|e| e.to_string())?,
                // Synthetic and never used: the peer is unreachable.
                secret: "x".repeat(32),
            }],
            HashSet::new(),
        )
        .map_err(|error| error.code.to_owned())?;
        assert!(!remote.refresh().await);
        assert!(remote.route("GET", "/api/v1/samples/1").is_none());
        assert!(remote.network_budget("/api/v1/samples/1", "GET").is_none());
        assert!(remote.announced().is_empty());
        Ok(())
    }
}
