//! The instance's security journal (ADR 0046), relayed from the identity service, which
//! checks that the caller administers the instance. No organization permission opens it.
use crate::{
    application::request::Operation,
    composition::State,
    error::{Error, Result},
};
use axum::{
    Json,
    body::to_bytes,
    extract::Request,
    http::header,
    response::{IntoResponse, Response},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;

const EVENTS: &str = "/api/admin/security-events";
const EXPORT: &str = "/api/admin/security-events/export";
const RETENTION: &str = "/api/admin/settings/security-retention";

pub(super) fn handles(operation: Operation) -> bool {
    matches!(
        operation,
        Operation::SecurityEvents
            | Operation::ExportSecurityEvents
            | Operation::SecurityRetention
            | Operation::SaveSecurityRetention
    )
}

pub(super) async fn handle(
    state: &State,
    request: Request,
    operation: Operation,
) -> Result<Response> {
    let identity = state.identity.as_ref().ok_or_else(Error::internal)?;
    let origin = state.origin.as_deref().ok_or_else(Error::internal)?;
    let raw_cookie = super::workspace::raw_cookie(request.headers()).to_owned();
    let session = identity.session(&raw_cookie).await?;
    if session.user.must_change_password {
        return Err(Error::new(403, "PASSWORD_CHANGE_REQUIRED"));
    }
    let (method, path, answer, input) = match operation {
        Operation::SecurityEvents => (
            "GET",
            EVENTS,
            "securityEventList",
            Some("securityEventsQueryInput"),
        ),
        Operation::ExportSecurityEvents => (
            "POST",
            EXPORT,
            "securityExport",
            Some("securityExportInput"),
        ),
        Operation::SecurityRetention => ("GET", RETENTION, "securityRetention", None),
        Operation::SaveSecurityRetention => (
            "PATCH",
            RETENTION,
            "securityRetention",
            Some("securityRetention"),
        ),
        _ => return Err(Error::internal()),
    };
    let mut path = path.to_owned();
    if method == "GET" {
        let query = super::workspace::query(request.uri())?;
        match input {
            Some(schema) => {
                let query = state.protocol.input(schema, query)?;
                path = with_query(&path, &query)?;
            }
            None if request.uri().query().is_some() => return Err(Error::invalid()),
            None => {}
        }
        let relay = identity
            .security_journal(&path, method, &raw_cookie, "", "", None)
            .await?;
        return reply(state, answer, relay.status, relay.payload, relay.cookies);
    }
    if request.uri().query().is_some() {
        return Err(Error::invalid());
    }
    super::csrf::mutation(&session, request.headers(), origin)?;
    state
        .limit(format!("security-journal:{}", session.user.id), 10)
        .await?;
    let csrf = request
        .headers()
        .get("x-csrf-token")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    if request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        != Some("application/json")
    {
        return Err(Error::new(415, "INVALID_REQUEST"));
    }
    let bytes = to_bytes(request.into_body(), 4096)
        .await
        .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
    let body = state.protocol.input(
        input.ok_or_else(Error::internal)?,
        serde_json::from_slice(&bytes)?,
    )?;
    let relay = identity
        .security_journal(&path, method, &raw_cookie, &csrf, origin, Some(&body))
        .await?;
    reply(state, answer, relay.status, relay.payload, relay.cookies)
}

/// The validated filters, encoded again: the browser's own query string is never relayed.
fn with_query(path: &str, query: &Value) -> Result<String> {
    let pairs: Vec<String> = query
        .as_object()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(|(key, value)| {
            let text = value
                .as_str()
                .map_or_else(|| value.to_string(), ToOwned::to_owned);
            format!("{key}={}", utf8_percent_encode(&text, NON_ALPHANUMERIC))
        })
        .collect();
    Ok(if pairs.is_empty() {
        path.to_owned()
    } else {
        format!("{path}?{}", pairs.join("&"))
    })
}

fn reply(
    state: &State,
    schema: &str,
    status: u16,
    payload: Value,
    cookies: Vec<String>,
) -> Result<Response> {
    if status != 200 {
        return Err(super::identity::upstream_error(status));
    }
    state
        .protocol
        .validate(schema, &payload)
        .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
    let mut response = Json(payload).into_response();
    super::identity::cookies(&mut response, cookies)?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::with_query;
    use serde_json::json;

    #[test]
    fn filters_are_encoded_again() {
        assert_eq!(
            with_query("/x", &json!({"limit":5,"search":"a&b=c d"}))
                .ok()
                .as_deref(),
            Some("/x?limit=5&search=a%26b%3Dc%20d")
        );
        assert_eq!(with_query("/x", &json!({})).ok().as_deref(), Some("/x"));
    }
}
