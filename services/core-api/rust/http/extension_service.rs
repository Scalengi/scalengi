//! Private HTTP surface of an extension service (ADR 0031). Only the Core calls it, with a
//! signed, single-use context; nothing here is reachable by a browser or a producer.
use crate::{
    application::request::Target,
    composition::Service,
    error::{Error, Result},
    extension_wire::{self as wire, CallBody, Context, Expected, HookBody, MachineBody, Purpose},
};
use axum::{
    Json, Router,
    body::{Bytes, to_bytes},
    extract::{Path, Request, State},
    http::{HeaderMap, HeaderValue, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use std::time::Duration;

/// Above the largest body the Core forwards (5.1 MB import), below its own response bound.
const MAXIMUM_BODY: usize = 6_000_000;

pub fn router(service: Service) -> Router {
    Router::new()
        .route(
            "/health/live",
            get(|| async { Json(json!({"status":"ok"})) }),
        )
        .route("/health/ready", get(ready))
        .route("/internal/v1/manifest", get(manifest))
        .route("/internal/v1/call", post(call))
        .route("/internal/v1/machine", post(machine))
        .route("/internal/v1/hook", post(hook))
        .route("/internal/v1/web/{*path}", get(web))
        .fallback(|| async { Error::new(404, "NOT_FOUND") })
        .method_not_allowed_fallback(|| async { Error::new(404, "NOT_FOUND") })
        .layer(middleware::from_fn(envelope))
        .with_state(service)
}

async fn envelope(request: Request, next: Next) -> Response {
    let started = std::time::Instant::now();
    let path = request.uri().path().to_owned();
    let mut response = match tokio::time::timeout(Duration::from_secs(10), next.run(request)).await
    {
        Ok(response) => response,
        Err(_) => Error::new(503, "REQUEST_TIMEOUT").into_response(),
    };
    // Neither the context, the body nor a producer credential is ever logged.
    tracing::info!(event = "extension.completed", path = %path, status = response.status().as_u16(), duration_ms = started.elapsed().as_millis() as u64);
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn verified(
    service: &Service,
    headers: &HeaderMap,
    purpose: Purpose,
    body: &[u8],
) -> Result<Context> {
    let header = headers
        .get(wire::HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or(Error::new(401, wire::REJECTED))?;
    let now = wire::now();
    let context = wire::verify(
        service.secret(),
        header,
        Expected {
            extension: service.id(),
            purpose,
            body,
            now,
        },
    )?;
    service.nonces().admit(&context, now)?;
    Ok(context)
}

async fn body(request: Request) -> Result<(HeaderMap, Bytes)> {
    let headers = request.headers().clone();
    let bytes = to_bytes(request.into_body(), MAXIMUM_BODY)
        .await
        .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
    Ok((headers, bytes))
}

async fn ready(State(service): State<Service>) -> Result<Json<Value>> {
    service.host().ready().await?;
    Ok(Json(json!({"status":"ok"})))
}

async fn manifest(State(service): State<Service>, headers: HeaderMap) -> Result<Response> {
    verified(&service, &headers, Purpose::Manifest, b"")?;
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        service.discovery().to_owned(),
    )
        .into_response())
}

async fn call(State(service): State<Service>, request: Request) -> Result<Json<Value>> {
    let (headers, bytes) = body(request).await?;
    let context = verified(&service, &headers, Purpose::Call, &bytes)?;
    let rejected = || Error::new(401, wire::REJECTED);
    let user = context.user.ok_or_else(rejected)?;
    let organization = context.organization.ok_or_else(rejected)?;
    let input: CallBody = serde_json::from_slice(&bytes)?;
    Ok(Json(
        service
            .host()
            .call(
                user,
                organization,
                &input.operation,
                Target {
                    id: input.id,
                    child: input.child,
                    element: input.element,
                    identity: None,
                },
                input.input,
                input.query,
            )
            .await?,
    ))
}

async fn machine(State(service): State<Service>, request: Request) -> Result<Json<Value>> {
    let (headers, bytes) = body(request).await?;
    let context = verified(&service, &headers, Purpose::Machine, &bytes)?;
    // A machine context names no human: one that does was not built for this endpoint.
    if context.user.is_some() || context.organization.is_some() {
        return Err(Error::new(401, wire::REJECTED));
    }
    let input: MachineBody = serde_json::from_slice(&bytes)?;
    Ok(Json(
        service
            .host()
            .machine(&input.operation, &input.secret, input.input)
            .await?,
    ))
}

async fn hook(State(service): State<Service>, request: Request) -> Result<Json<Value>> {
    let (headers, bytes) = body(request).await?;
    let context = verified(&service, &headers, Purpose::Hook, &bytes)?;
    let rejected = || Error::new(401, wire::REJECTED);
    let user = context.user.ok_or_else(rejected)?;
    let organization = context.organization.ok_or_else(rejected)?;
    let input: HookBody = serde_json::from_slice(&bytes)?;
    Ok(Json(
        service
            .host()
            .hook(user, organization, &input.hook, input.input)
            .await?,
    ))
}

/// Interface files, fetched once per version by the Core, which serves them to browsers.
async fn web(
    State(service): State<Service>,
    Path(path): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    verified(&service, &headers, Purpose::Manifest, b"")?;
    let missing = || Error::new(404, "NOT_FOUND");
    let content_type = wire::asset(&path).ok_or_else(missing)?;
    let root = service.web_root().ok_or_else(missing)?;
    let bytes = tokio::fs::read(root.join(&path))
        .await
        .map_err(|_| missing())?;
    Ok(([(header::CONTENT_TYPE, content_type)], bytes).into_response())
}
