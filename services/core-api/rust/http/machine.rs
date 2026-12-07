//! Deliberate machine-only transport. A Bearer never authenticates workspace or identity routes.
use crate::{
    composition::State,
    error::{Error, Result},
    extension::ExtensionRoute,
};
use axum::{
    Json,
    body::to_bytes,
    extract::{Request, State as ExtractState},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::Value;

pub(super) async fn handle(
    ExtractState(state): ExtractState<State>,
    request: Request,
    route: &'static ExtensionRoute,
) -> Response {
    let result = async {
        let (secret, input) = admit(request, route).await?;
        state.service()?.machine(route, &secret, input).await
    }
    .await;
    respond(result, route)
}

/// A refused credential names the realm of the route, never the reason.
pub(super) fn respond(result: Result<Value>, route: &ExtensionRoute) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => {
            let unauthorized = super::error::status(error.kind) == StatusCode::UNAUTHORIZED;
            let mut response = error.into_response();
            if unauthorized
                && let Some(realm) = &route.realm
                && let Ok(value) = HeaderValue::from_str(&format!("Bearer realm=\"{realm}\""))
            {
                response
                    .headers_mut()
                    .insert(header::WWW_AUTHENTICATE, value);
            }
            response
        }
    }
}

/// Transport checks shared by in-process and gateway routes; returns the bearer and the body.
pub(super) async fn admit(request: Request, route: &ExtensionRoute) -> Result<(String, Value)> {
    let headers = request.headers();
    if request.uri().query().is_some()
        || headers.contains_key(header::COOKIE)
        || headers.contains_key(header::ORIGIN)
        || headers.contains_key("x-organization-id")
    {
        return Err(Error::new(400, "INGESTION_MACHINE_ONLY"));
    }
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1 {
        return Err(Error::new(401, "UNAUTHORIZED"));
    }
    let secret = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split_once(' ')
                .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
                .map(|(_, secret)| secret)
        })
        .filter(|s| route.secret_length.is_none_or(|length| s.len() == length))
        .ok_or(Error::new(401, "UNAUTHORIZED"))?
        .to_owned();
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(str::trim)
        != Some("application/json")
    {
        return Err(Error::new(415, "INVALID_REQUEST"));
    }
    let bytes = to_bytes(request.into_body(), route.body_limit.unwrap_or(65536))
        .await
        .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
    Ok((secret, serde_json::from_slice(&bytes)?))
}
