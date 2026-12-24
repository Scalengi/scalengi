mod account_sessions;
mod auth;
mod body;
mod budgets;
pub(crate) mod csrf;
pub(crate) mod error;
pub(crate) mod extension_service;
mod extension_web;
mod gateway;
mod identity;
mod machine;
mod members;
mod odata;
mod peer;
mod routes;
mod second_factor;
mod security_journal;
mod share;
mod streaming;
mod view_as;
mod workspace;
use crate::application::workspace::{BrandingImage, DEFAULT_TOOL_NAME};
use crate::{
    application::request::Operation,
    composition::State,
    error::{Error, Result},
};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State as ExtractState},
    http::{HeaderValue, Method, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{MethodFilter, MethodRouter, get},
};
use serde_json::json;
use std::net::SocketAddr;
use tower_http::services::ServeDir;
use tracing::Instrument;
pub fn router(state: State) -> Result<Router> {
    let mut app = Router::new();
    let mut endpoints = std::collections::HashSet::new();
    for route in routes::routes()? {
        endpoints.insert((route.path.clone(), route.method.clone()));
        let filter = method_filter(&route.method)?;
        let operation = route.operation;
        let handler = match route.kind.as_str() {
            "public" => match operation {
                Operation::HealthLive => get(|| async { Json(json!({"status":"ok"})) }),
                Operation::HealthReady => get(ready),
                Operation::Capabilities => get(capabilities),
                Operation::OpenApi => get(openapi),
                Operation::Platform => get(platform),
                Operation::Extensions => get(extension_web::list),
                Operation::PublicBranding if state.workspace() => get(public_branding),
                Operation::PublicBranding => get(|| async { Json(default_branding()) }),
                Operation::PublicBrandingIcon if state.workspace() => {
                    get(|s: ExtractState<State>| branding_image(s, BrandingImage::Icon))
                }
                Operation::PublicBrandingLogo if state.workspace() => {
                    get(|s: ExtractState<State>| branding_image(s, BrandingImage::Logo))
                }
                Operation::PublicBrandingIcon | Operation::PublicBrandingLogo => continue,
                Operation::PublicProcess if state.workspace() => get(public_process),
                Operation::PublicProcess => continue,
                _ => return Err(Error::internal()),
            },
            "auth" if state.workspace() => MethodRouter::new().on(filter, auth::relay),
            "identity" if state.workspace() => MethodRouter::new()
                .on(filter, move |state, request| {
                    identity::handle(state, request, operation)
                }),
            "workspace" if state.workspace() => {
                let pattern = route.path.clone();
                MethodRouter::new().on(filter, move |state, request| {
                    let pattern = pattern.clone();
                    async move { workspace::handle(state, request, operation, &pattern).await }
                })
            }
            "auth" | "identity" | "workspace" => continue,
            _ => return Err(Error::internal()),
        };
        app = app.route(&route.path, handler);
    }
    if state.workspace() {
        for route in state.protocol.extension_routes() {
            if !endpoints.insert((route.path.clone(), route.method.clone())) {
                return Err(Error::internal());
            }
            let filter = method_filter(&route.method)?;
            let handler = match route.kind.as_str() {
                "workspace" => {
                    let pattern = route.path.clone();
                    MethodRouter::new().on(filter, move |state, request| {
                        let pattern = pattern.clone();
                        async move {
                            workspace::handle(state, request, Operation::Extension(route), &pattern)
                                .await
                        }
                    })
                }
                "machine" => MethodRouter::new().on(filter, move |state, request| {
                    machine::handle(state, request, route)
                }),
                _ => return Err(Error::internal()),
            };
            app = app.route(&route.path, handler);
        }
    }
    if let Some(root) = state.web_root.as_ref() {
        app = app
            .nest_service("/assets", ServeDir::new(root.join("assets")))
            // Stable modules the interfaces of extensions import: one React, one host kit.
            .nest_service("/host", ServeDir::new(root.join("host")))
            // Scalengi's own browser icon, replaced in the page by the branding's.
            .route_service(
                "/favicon.png",
                tower_http::services::ServeFile::new(root.join("favicon.png")),
            )
            .route("/", get(index));
    }
    if state.workspace() {
        app = app.route("/extensions/{id}/{*path}", get(extension_web::file));
        // Read-only OData feed: feed tokens, never the session cookie.
        app = app
            .route("/odata/v1", get(odata::handle))
            .route("/odata/v1/", get(odata::handle))
            .route("/odata/v1/{*path}", get(odata::handle));
    }
    // Extension services are discovered at run time: their routes are resolved here,
    // after every route of this process, which they can therefore never shadow.
    let app = if state.remote.is_some() {
        // A path shared with this process under another method is still theirs to answer.
        app.fallback(gateway::handle)
            .method_not_allowed_fallback(gateway::handle)
    } else {
        app.fallback(|| async { Error::new(404, "NOT_FOUND") })
            .method_not_allowed_fallback(|| async { Error::new(404, "NOT_FOUND") })
    };
    Ok(app
        .layer(middleware::from_fn_with_state(state.clone(), security))
        .with_state(state))
}
fn method_filter(method: &str) -> Result<MethodFilter> {
    match method {
        "get" => Ok(MethodFilter::GET),
        "post" => Ok(MethodFilter::POST),
        "put" => Ok(MethodFilter::PUT),
        "delete" => Ok(MethodFilter::DELETE),
        "patch" => Ok(MethodFilter::PATCH),
        _ => Err(Error::internal()),
    }
}
async fn security(
    ExtractState(state): ExtractState<State>,
    mut req: Request,
    next: Next,
) -> Response {
    let request_id = uuid::Uuid::new_v4().to_string();
    let started = std::time::Instant::now();
    if state.any_address
        && let Some(configured) = state.origin.as_deref().and_then(|o| o.parse().ok())
        && let Some(asked) = req.headers().get(header::ORIGIN)
        && opened_origin(req.headers()).is_some_and(|opened| asked == opened.as_str())
    {
        // Same origin as the page itself: every later check compares with the configured
        // one, as for a request from that address. Any other site keeps its own origin.
        req.headers_mut().insert(header::ORIGIN, configured);
    }
    let route = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|p| p.as_str().to_owned())
        .unwrap_or_else(|| "unmatched".into());
    let span = tracing::info_span!("http_request", request_id = %request_id, route = %route, method = %req.method());
    let path = req.uri().path().to_owned();
    let method = req.method().clone();
    let address = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|a| {
            peer::client(a.0.ip(), req.headers(), &state.trusted_proxies.current())
                .map(peer::bucket)
        })
        .unwrap_or_else(|| Ok("in-process-test".into()));
    let budget = state
        .protocol
        .network_budget(&path, method.as_str())
        .or_else(|| {
            state
                .remote
                .as_ref()
                .and_then(|remote| remote.network_budget(&path, method.as_str()))
        })
        .unwrap_or_else(|| budgets::network(&path, method.as_str()));
    let check = match address {
        Ok(address) => {
            let check = state
                .limit(format!("network:{address}:{}", budget.key), budget.maximum)
                .await;
            req.extensions_mut().insert(peer::ClientAddress(address));
            check
        }
        Err(error) => Err(error),
    };
    let client = crate::context::Client {
        request_id: request_id.clone(),
        address: req
            .extensions()
            .get::<peer::ClientAddress>()
            .map(|address| address.0.clone())
            .unwrap_or_default(),
        user_agent: workspace::user_agent(req.headers()),
    };
    let is_stream = method == Method::GET && path.contains("/document/live/");
    req.extensions_mut().insert(request_id.clone());
    let mut response = match check {
        // A feed client reads OData errors, not the API's shape.
        Err(_) if odata::feed_path(&path) => odata::limited(),
        Err(e) => e.into_response(),
        Ok(()) => {
            if is_stream {
                crate::context::CLIENT
                    .scope(client, next.run(req).instrument(span.clone()))
                    .await
            } else {
                match tokio::time::timeout(
                    budgets::timeout(&path, method.as_str()),
                    crate::context::CLIENT.scope(client, next.run(req).instrument(span.clone())),
                )
                .await
                {
                    Ok(r) => r,
                    Err(_) => Error::new(503, "REQUEST_TIMEOUT").into_response(),
                }
            }
        }
    };
    tracing::info!(parent: &span, event = "http.completed", status = response.status().as_u16(), duration_ms = started.elapsed().as_millis() as u64);
    // A failure names its request at any log level, so that an error line
    // can be tied to the response that carried the same identifier.
    if response.status().is_server_error() {
        tracing::error!(event = "http.failed", request_id = %request_id, route = %route, method = %method, status = response.status().as_u16(), duration_ms = started.elapsed().as_millis() as u64);
    }
    if let Some(code) = response.extensions().get::<crate::http::error::ErrorCode>() {
        // Correlation is generated here, never accepted from an untrusted request.
        let payload = json!({"error":code.0,"requestId":request_id}).to_string();
        *response.body_mut() = axum::body::Body::from(payload);
        response.headers_mut().remove(header::CONTENT_LENGTH);
    }
    let response_status_is_cacheable = response.status().is_success();
    let response_is_limited = response.status() == axum::http::StatusCode::TOO_MANY_REQUESTS;
    let headers = response.headers_mut();
    for (key, value) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("cross-origin-resource-policy", "same-origin"),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-embedder-policy", "require-corp"),
        ("referrer-policy", "no-referrer"),
        (
            "permissions-policy",
            "camera=(), microphone=(), geolocation=()",
        ),
    ] {
        headers.insert(key, HeaderValue::from_static(value));
    }
    if response_status_is_cacheable && budgets::immutable_asset(&path, method.as_str()) {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    if response_is_limited {
        headers.insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
    }
    let policy = if state.production {
        "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'; upgrade-insecure-requests"
    } else {
        "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'"
    };
    headers.insert("content-security-policy", HeaderValue::from_static(policy));
    if state.production {
        headers.insert(
            "strict-transport-security",
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
    if let Ok(v) = request_id.parse() {
        headers.insert("x-request-id", v);
    }
    response
}
async fn ready(ExtractState(s): ExtractState<State>) -> Result<Json<serde_json::Value>> {
    if s.workspace() {
        s.service()?.ready().await?;
    }
    if let Some(i) = s.identity.as_ref() {
        i.ready().await?;
    }
    Ok(Json(json!({"status":"ok"})))
}
async fn capabilities(ExtractState(s): ExtractState<State>) -> Json<serde_json::Value> {
    Json(
        // No single address to announce when any of them signs in.
        json!({"workspace":s.workspace(),"defaultLocale":s.default_locale,"publicOrigin":s.origin.filter(|_| !s.any_address)}),
    )
}
/// The OpenAPI description generated from the route manifest, served as built.
async fn openapi() -> Response {
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        include_str!("../../../../docs/contracts/core-openapi.json"),
    )
        .into_response()
}
async fn platform(ExtractState(s): ExtractState<State>) -> Json<serde_json::Value> {
    Json(
        json!({"name":"Scalengi","coreApiVersion":1,"modules":if s.workspace(){
            let mut packages = vec![json!({"id":"scalengi.modeling","title":"Scalengi Modeling","version":s.protocol.metadata["packageVersion"],"coreApiVersion":1})];
            // Only packages compiled into this binary are announced (ADR 0030).
            if crate::editions::compiled("inventory") {
                packages.push(json!({"id":"scalengi.inventory","title":"Scalengi Inventory","version":"0.1.0-alpha.5","coreApiVersion":1}));
            }
            packages.extend(s.protocol.manifests().map(|manifest| {
                json!({
                    "id": format!("scalengi.{}", manifest.id),
                    "title": manifest.title,
                    "version": manifest.version,
                    "coreApiVersion": 1
                })
            }));
            if let Some(remote) = s.remote.as_ref() {
                packages.extend(remote.announced().into_iter().map(|(id, title, version)| {
                    json!({"id":format!("scalengi.{id}"),"title":title,"version":version,"coreApiVersion":1})
                }));
            }
            json!(packages)
        }else{json!([])}}),
    )
}
async fn index(ExtractState(s): ExtractState<State>, req: Request) -> Result<Response> {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok());
    if let Some(target) = s
        .origin
        .as_deref()
        .filter(|_| !s.any_address)
        .zip(host)
        .and_then(|(origin, host)| loopback_alias(origin, host))
    {
        // Cookies and the origin check belong to one name: send the browser there.
        // The fragment that carries the application route survives the redirect.
        return Ok((
            axum::http::StatusCode::TEMPORARY_REDIRECT,
            [(header::LOCATION, target)],
        )
            .into_response());
    }
    let site = site(&s, req.headers());
    let root = s.web_root.ok_or(Error::new(404, "NOT_FOUND"))?;
    let bytes = tokio::fs::read(root.join("index.html"))
        .await
        .map_err(|_| Error::internal())?;
    // The tool name and icon of the instance reach link previews, which run no script.
    // Branding unavailable: the page still opens, as Scalengi.
    let branding = match s.workspace.as_ref() {
        Some(service) => service.public_branding().await.ok(),
        None => None,
    };
    let page = match (branding, String::from_utf8(bytes)) {
        (Some(branding), Ok(html)) => branded_index(&html, &branding, site.as_deref()).into_bytes(),
        (_, Ok(html)) => html.into_bytes(),
        (_, Err(error)) => error.into_bytes(),
    };
    Ok(([(header::CONTENT_TYPE, "text/html; charset=utf-8")], page).into_response())
}
fn default_branding() -> serde_json::Value {
    json!({"name":DEFAULT_TOOL_NAME,"icon":null,"logo":null})
}
async fn public_branding(ExtractState(s): ExtractState<State>) -> Result<Json<serde_json::Value>> {
    Ok(Json(s.service()?.public_branding().await?))
}
async fn branding_image(
    ExtractState(s): ExtractState<State>,
    image: BrandingImage,
) -> Result<Response> {
    let (kind, bytes) = s.service()?.public_branding_image(image).await?;
    Ok((
        [
            (header::CONTENT_TYPE, kind),
            // An SVG opened on its own stays a picture: no script, no style fetch.
            (header::CONTENT_DISPOSITION, "inline"),
        ],
        bytes,
    )
        .into_response())
}
fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
/// The served page with the instance's tool name (title and Open Graph) and icon.
fn branded_index(html: &str, branding: &serde_json::Value, origin: Option<&str>) -> String {
    let name = escape_html(branding["name"].as_str().unwrap_or(DEFAULT_TOOL_NAME));
    let mut page = html.replacen(
        "<title>Scalengi</title>",
        &format!("<title>{name}</title>"),
        1,
    );
    if let Some(icon) = branding["icon"].as_str() {
        page = page.replacen(
            "href=\"/favicon.png\"",
            &format!("href=\"{}\"", escape_html(icon)),
            1,
        );
        page = page.replacen("type=\"image/png\" href=", "href=", 1);
    }
    let mut meta = format!(
        "<meta property=\"og:title\" content=\"{name}\" /><meta property=\"og:site_name\" content=\"{name}\" />"
    );
    if let (Some(origin), Some(image)) = (
        origin,
        branding["logo"].as_str().or(branding["icon"].as_str()),
    ) {
        meta.push_str(&format!(
            "<meta property=\"og:image\" content=\"{}{}\" />",
            escape_html(origin),
            escape_html(image)
        ));
    }
    match page.find("</head>") {
        Some(position) => {
            page.insert_str(position, &meta);
            page
        }
        None => page,
    }
}
/// The plain HTTP origin of the address the client opened, from its `Host`.
fn opened_origin(headers: &axum::http::HeaderMap) -> Option<String> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    let url = reqwest::Url::parse(&format!("http://{host}")).ok()?;
    let plain = url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none();
    plain.then(|| url.origin().ascii_serialization())
}
/// Origin of the absolute links in an answer: the configured one, or the address the
/// client opened when any of them is accepted.
fn site(state: &State, headers: &axum::http::HeaderMap) -> Option<String> {
    state
        .any_address
        .then(|| opened_origin(headers))
        .flatten()
        .or_else(|| state.origin.clone())
}
/// The configured origin when the page was opened through another loopback name
/// (`127.0.0.1` for `localhost`, for example). Only a local installation has a
/// loopback origin, so a deployment behind its own domain is never redirected.
fn loopback_alias(origin: &str, host: &str) -> Option<String> {
    fn loopback(name: &str) -> bool {
        name == "localhost"
            || name.ends_with(".localhost")
            || name
                .trim_start_matches('[')
                .trim_end_matches(']')
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    }
    let configured = reqwest::Url::parse(origin).ok()?;
    let requested = reqwest::Url::parse(&format!("{}://{host}", configured.scheme())).ok()?;
    let (wanted, asked) = (configured.host_str()?, requested.host_str()?);
    (loopback(wanted) && loopback(asked) && !wanted.eq_ignore_ascii_case(asked))
        .then(|| format!("{}/", configured.origin().ascii_serialization()))
}
async fn public_process(
    ExtractState(s): ExtractState<State>,
    axum::extract::Path(token): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>> {
    Ok(Json(s.service()?.public_process(&token).await?))
}

#[cfg(test)]
mod branding_tests {
    use super::branded_index;
    use serde_json::json;
    const PAGE: &str = "<html><head><title>Scalengi</title><link rel=\"icon\" type=\"image/png\" href=\"/favicon.png\" /></head><body></body></html>";
    #[test]
    fn the_page_carries_the_escaped_name_and_the_custom_icon() {
        let page = branded_index(
            PAGE,
            &json!({"name":"Atlas <EA> & co","icon":"/api/v1/branding/icon?v=12","logo":null}),
            Some("https://ea.example.org"),
        );
        assert!(page.contains("<title>Atlas &lt;EA&gt; &amp; co</title>"));
        assert!(
            page.contains("<meta property=\"og:title\" content=\"Atlas &lt;EA&gt; &amp; co\" />")
        );
        assert!(page.contains("<link rel=\"icon\" href=\"/api/v1/branding/icon?v=12\" />"));
        assert!(page.contains("content=\"https://ea.example.org/api/v1/branding/icon?v=12\""));
        assert!(!page.contains("favicon.png"));
    }
    #[test]
    fn without_branding_the_page_stays_scalengi() {
        let page = branded_index(
            PAGE,
            &json!({"name":"Scalengi","icon":null,"logo":null}),
            None,
        );
        assert!(page.contains("<title>Scalengi</title>"));
        assert!(page.contains("href=\"/favicon.png\""));
        assert!(!page.contains("og:image"));
    }
}
#[cfg(test)]
mod loopback_tests {
    use super::loopback_alias;
    #[test]
    fn local_names_lead_to_the_configured_origin() {
        let origin = "http://localhost:8080";
        assert_eq!(
            loopback_alias(origin, "127.0.0.1:8080").as_deref(),
            Some("http://localhost:8080/")
        );
        assert_eq!(
            loopback_alias(origin, "[::1]:8080").as_deref(),
            Some("http://localhost:8080/")
        );
        assert_eq!(loopback_alias(origin, "localhost:8080"), None);
        assert_eq!(loopback_alias(origin, "LOCALHOST:8080"), None);
    }
    #[test]
    fn deployments_and_foreign_hosts_are_never_redirected() {
        assert_eq!(
            loopback_alias("https://scalengi.example.com", "127.0.0.1:4000"),
            None
        );
        assert_eq!(
            loopback_alias("http://localhost:8080", "evil.example:8080"),
            None
        );
        assert_eq!(
            loopback_alias("http://localhost:8080", "10.0.0.5:8080"),
            None
        );
        assert_eq!(loopback_alias("http://localhost:8080", "not a host"), None);
    }
}
