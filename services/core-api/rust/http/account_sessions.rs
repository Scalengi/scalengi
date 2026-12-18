//! Active sessions of an account (backlog #68), relayed to the identity service, which owns
//! the sessions and checks the caller's session, security token and administrator role.
//! A closed session fails its next check: its live connections end within a second, as
//! when it signs out.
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
use uuid::Uuid;

pub(super) fn handles(operation: Operation) -> bool {
    matches!(
        operation,
        Operation::AccountSessions
            | Operation::CloseOtherSessions
            | Operation::CloseAccountSession
            | Operation::CloseMemberSessions
    )
}

/// The path segment after `prefix`, as a UUID: what the browser sent is never relayed as is.
fn id_after(path: &str, prefix: &str) -> Result<Uuid> {
    path.strip_prefix(prefix)
        .and_then(|rest| rest.split('/').next())
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| Error::new(404, "NOT_FOUND"))
}

pub(super) async fn handle(
    state: &State,
    request: Request,
    operation: Operation,
) -> Result<Response> {
    let identity = state.identity.as_ref().ok_or_else(Error::internal)?;
    let origin = state.origin.as_deref().ok_or_else(Error::internal)?;
    if request.uri().query().is_some() {
        return Err(Error::invalid());
    }
    let raw_cookie = super::workspace::raw_cookie(request.headers()).to_owned();
    let session = identity.session(&raw_cookie).await?;
    if session.user.must_change_password {
        return Err(Error::new(403, "PASSWORD_CHANGE_REQUIRED"));
    }
    let request_path = request.uri().path().to_owned();
    let (method, path, input) = match operation {
        Operation::AccountSessions => ("GET", "/api/auth/sessions".to_owned(), None),
        Operation::CloseOtherSessions => (
            "POST",
            "/api/auth/sessions/close-others".to_owned(),
            Some("closeSessionsInput"),
        ),
        Operation::CloseAccountSession => (
            "DELETE",
            format!(
                "/api/auth/sessions/{}",
                id_after(&request_path, "/api/auth/sessions/")?
            ),
            None,
        ),
        Operation::CloseMemberSessions => (
            "POST",
            format!(
                "/api/admin/users/{}/sessions/close",
                id_after(&request_path, "/api/admin/users/")?
            ),
            Some("closeSessionsInput"),
        ),
        _ => return Err(Error::internal()),
    };
    let answer = if method == "GET" {
        "accountSessions"
    } else {
        "sessionsClosed"
    };
    let relay = if method == "GET" {
        identity
            .account_sessions(&path, method, &raw_cookie, "", "", None)
            .await?
    } else {
        super::csrf::mutation(&session, request.headers(), origin)?;
        state
            .limit(format!("account-sessions:{}", session.user.id), 20)
            .await?;
        let csrf = request
            .headers()
            .get("x-csrf-token")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_owned();
        let body = match input {
            Some(schema) => {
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
                let bytes = to_bytes(request.into_body(), 1024)
                    .await
                    .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
                Some(
                    state
                        .protocol
                        .input(schema, serde_json::from_slice(&bytes)?)?,
                )
            }
            None => None,
        };
        identity
            .account_sessions(&path, method, &raw_cookie, &csrf, origin, body.as_ref())
            .await?
    };
    match relay.status {
        200 => {}
        400 => return Err(Error::new(400, "CURRENT_SESSION")),
        status => return Err(super::identity::upstream_error(status)),
    }
    state
        .protocol
        .validate(answer, &relay.payload)
        .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
    let mut response = Json(relay.payload).into_response();
    super::identity::cookies(&mut response, relay.cookies)?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::id_after;

    #[test]
    fn only_a_uuid_is_relayed() {
        let id = "5f0f4a52-6a0e-4c0e-9d0e-2f3f7d1f6a01";
        assert_eq!(
            id_after(&format!("/api/auth/sessions/{id}"), "/api/auth/sessions/")
                .map(|id| id.to_string())
                .ok()
                .as_deref(),
            Some(id)
        );
        assert!(id_after("/api/auth/sessions/..%2Fme", "/api/auth/sessions/").is_err());
        assert!(id_after("/api/admin/users/x/sessions/close", "/api/admin/users/").is_err());
    }
}
