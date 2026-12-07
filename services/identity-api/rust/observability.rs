//! Bounded security events: never record URLs, inputs, cookies or credential material.
use axum::{
    extract::{MatchedPath, Request},
    middleware::Next,
    response::Response,
};
use tracing::Instrument;

pub async fn request(req: Request, next: Next) -> Response {
    let started = std::time::Instant::now();
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(MatchedPath::as_str)
        .unwrap_or("unmatched");
    let security = route.starts_with("/api/admin/")
        || matches!(
            route,
            "/api/auth/login"
                | "/api/auth/logout"
                | "/api/auth/password"
                | "/api/auth/register"
                | "/api/auth/oidc/callback"
        );
    let request_id = uuid::Uuid::new_v4().to_string();
    let span = tracing::info_span!("identity_request", request_id = %request_id, route, method = %req.method());
    let mut response = next.run(req).instrument(span.clone()).await;
    if security || response.status().is_server_error() {
        tracing::info!(parent: &span, event = "identity.request.completed", status = response.status().as_u16(), duration_ms = started.elapsed().as_millis() as u64);
    }
    if let Ok(value) = request_id.parse() {
        response.headers_mut().insert("x-request-id", value);
    }
    response
}

pub fn audit(action: &'static str, actor: &str, resource: &str) {
    tracing::info!(
        event = "identity.security",
        action,
        actor_id = actor,
        resource_id = resource
    );
}
