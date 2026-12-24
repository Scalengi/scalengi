//! Closed identity endpoints. Organization roles never authorize installation settings.
use crate::{
    application::request::Operation,
    composition::State,
    error::{Error, Result},
};
use axum::{
    Json,
    body::to_bytes,
    extract::{Request, State as ExtractState},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;

pub(super) async fn handle(
    ExtractState(state): ExtractState<State>,
    request: Request,
    operation: Operation,
) -> Result<Response> {
    if request.headers().contains_key(header::AUTHORIZATION) {
        return Err(Error::new(401, "UNAUTHORIZED"));
    }
    if operation != Operation::AuthenticationConfig {
        super::view_as::outside(request.headers())?;
    }
    if super::account_sessions::handles(operation) {
        return super::account_sessions::handle(&state, request, operation).await;
    }
    if super::second_factor::handles(operation) {
        return super::second_factor::handle(&state, request, operation).await;
    }
    if super::security_journal::handles(operation) {
        return super::security_journal::handle(&state, request, operation).await;
    }
    let identity = state.identity.as_ref().ok_or_else(Error::internal)?;
    let raw_cookie = super::workspace::raw_cookie(request.headers());
    if matches!(operation, Operation::OidcStart | Operation::OidcCallback) {
        let path = request.uri().path();
        let query = request.uri().query().unwrap_or("");
        let parsed = super::workspace::query(request.uri())?;
        let allowed: &[&str] = if operation == Operation::OidcStart {
            &["returnTo"]
        } else {
            &[
                "code",
                "state",
                "error",
                "error_description",
                "session_state",
                "iss",
            ]
        };
        if parsed
            .as_object()
            .ok_or_else(Error::invalid)?
            .keys()
            .any(|key| !allowed.contains(&key.as_str()))
        {
            return Err(Error::invalid());
        }
        let relay = identity.oidc_redirect(path, raw_cookie, query).await?;
        let location = relay
            .location
            .as_deref()
            .ok_or_else(|| upstream_error(relay.status))?;
        if !safe_location(
            location,
            operation == Operation::OidcStart,
            state.production,
        ) {
            return Err(Error::new(503, "UNSAFE_IDENTITY_REDIRECT"));
        }
        let mut response = StatusCode::SEE_OTHER.into_response();
        response.headers_mut().insert(
            header::LOCATION,
            HeaderValue::from_str(location).map_err(|_| Error::internal())?,
        );
        cookies(&mut response, relay.cookies)?;
        return Ok(response);
    }
    if request.uri().query().is_some() {
        return Err(Error::invalid());
    }
    let (path, method, schema) = match operation {
        Operation::AuthenticationConfig => ("/api/auth/bootstrap", "GET", "authenticationConfig"),
        Operation::IdentityAdministration => {
            ("/api/auth/administration", "GET", "identityAdministration")
        }
        Operation::OidcSettings => ("/api/admin/settings/oidc", "GET", "adminOidcSettings"),
        Operation::SaveOidcSettings => ("/api/admin/settings/oidc", "PATCH", "adminOidcSettings"),
        Operation::LinkOidc => ("/api/auth/oidc/link", "POST", "authorizationRedirect"),
        _ => return Err(Error::new(404, "NOT_FOUND")),
    };
    let mut body = None;
    let mut csrf = String::new();
    if matches!(operation, Operation::SaveOidcSettings | Operation::LinkOidc) {
        let session = identity.session(raw_cookie).await?;
        session.ready()?;
        let origin = state.origin.as_deref().ok_or_else(Error::internal)?;
        super::csrf::mutation(&session, request.headers(), origin)?;
        let action = if operation == Operation::LinkOidc {
            "identity-link"
        } else {
            "identity-settings"
        };
        state
            .limit(format!("{action}:{}", session.user.id), 10)
            .await?;
        csrf = request
            .headers()
            .get("x-csrf-token")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned();
        if request
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .map(str::trim)
            != Some("application/json")
        {
            return Err(Error::new(415, "INVALID_REQUEST"));
        }
    }
    // Own the filtered cookie before consuming the request body.
    let raw_cookie = raw_cookie.to_owned();
    if matches!(operation, Operation::SaveOidcSettings | Operation::LinkOidc) {
        let bytes = to_bytes(request.into_body(), 16 * 1024)
            .await
            .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
        let input = state.protocol.input(
            if operation == Operation::LinkOidc {
                "oidcLinkInput"
            } else {
                "oidcSettings"
            },
            serde_json::from_slice(&bytes)?,
        )?;
        if operation == Operation::SaveOidcSettings
            && input["enabled"] == true
            && input["redirectUrl"]
                != format!(
                    "{}/api/auth/oidc/callback",
                    state.origin.as_deref().ok_or_else(Error::internal)?
                )
        {
            return Err(Error::invalid());
        }
        body = Some(input);
    }
    let relay = identity
        .call(
            path,
            method,
            &raw_cookie,
            &csrf,
            state.origin.as_deref().unwrap_or(""),
            body.as_ref(),
        )
        .await?;
    if relay.status != 200 {
        return Err(upstream_error(relay.status));
    }
    let value = if operation == Operation::AuthenticationConfig {
        relay.payload.get("oidc").cloned().unwrap_or_else(|| json!({
            "enabled":false,"providerName":null,"localLoginEnabled":true,"jitProvisioning":false,"endSessionUrl":null
        }))
    } else {
        relay.payload
    };
    state
        .protocol
        .validate(schema, &value)
        .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
    if operation == Operation::LinkOidc
        && !value["authorizationUrl"]
            .as_str()
            .is_some_and(|url| safe_location(url, true, state.production))
    {
        return Err(Error::new(503, "UNSAFE_IDENTITY_REDIRECT"));
    }
    let mut response = Json(value).into_response();
    cookies(&mut response, relay.cookies)?;
    Ok(response)
}

pub(super) fn upstream_error(status: u16) -> Error {
    match status {
        401 => Error::new(401, "UNAUTHORIZED"),
        403 => Error::new(403, "FORBIDDEN"),
        400 | 404 | 409 | 429 => Error::new(status, "IDENTITY_REQUEST_REJECTED"),
        _ => Error::new(503, "IDENTITY_UNAVAILABLE"),
    }
}
pub(super) fn cookies(response: &mut Response, values: Vec<String>) -> Result<()> {
    for value in values {
        response.headers_mut().append(
            header::SET_COOKIE,
            HeaderValue::from_str(&value).map_err(|_| Error::internal())?,
        );
    }
    Ok(())
}
fn safe_location(value: &str, provider: bool, secure: bool) -> bool {
    if value.chars().any(char::is_control) || value.contains('\\') {
        return false;
    }
    if !provider {
        return value.starts_with('/') && !value.starts_with("//");
    }
    reqwest::Url::parse(value).is_ok_and(|url| {
        url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https"
                || (!secure
                    && url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    })
}

#[cfg(test)]
mod tests {
    use super::safe_location;
    #[test]
    fn oidc_redirects_keep_the_callback_on_the_application() {
        for value in [
            "//evil.invalid",
            "https://evil.invalid",
            "/\\evil.invalid",
            "/\nevil",
        ] {
            assert!(!safe_location(value, false, true));
        }
        assert!(safe_location("/?ssoError=oidc_token_invalid", false, true));
        assert!(safe_location(
            "https://identity.example.com/authorize?state=abc",
            true,
            true
        ));
        assert!(!safe_location("javascript:alert(1)", true, false));
        assert!(!safe_location("http://localhost/authorize", true, true));
    }
}
