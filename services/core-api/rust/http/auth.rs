use crate::{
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
use serde_json::{Value, json};
pub async fn relay(ExtractState(s): ExtractState<State>, req: Request) -> Result<Response> {
    if req.headers().contains_key(header::AUTHORIZATION) {
        return Err(Error::new(401, "UNAUTHORIZED"));
    }
    let origin = s.origin.as_deref().ok_or_else(Error::internal)?;
    let identity = s.identity.as_ref().ok_or_else(Error::internal)?;
    let path = req.uri().path().to_owned();
    let asked = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok());
    if asked != Some(origin) {
        // Signing in from another address than PUBLIC_ORIGIN is a setting to fix,
        // not a session to refresh: say so.
        return Err(Error::new(
            403,
            if asked.is_some() && path == "/api/auth/login" {
                "ORIGIN_MISMATCH"
            } else {
                "CSRF_REJECTED"
            },
        ));
    }
    let method = req.method().as_str().to_owned();
    let headers = req.headers().clone();
    if path != "/api/auth/logout" {
        super::view_as::outside(&headers)?;
    }
    let client = req
        .extensions()
        .get::<super::peer::ClientAddress>()
        .cloned();
    if path != "/api/auth/login" {
        super::csrf::mutation(
            &identity
                .session(super::workspace::raw_cookie(&headers))
                .await?,
            &headers,
            origin,
        )?;
    }
    let bytes = to_bytes(req.into_body(), 65536)
        .await
        .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
    let value: Value = if bytes.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&bytes)?
    };
    let schema = match path.as_str() {
        "/api/auth/login" => "loginInput",
        "/api/auth/logout" => "logoutInput",
        "/api/auth/me" => "profileInput",
        "/api/auth/password" => "passwordInput",
        _ => return Err(Error::new(404, "NOT_FOUND")),
    };
    if !bytes.is_empty()
        && headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .map(str::trim)
            != Some("application/json")
    {
        return Err(Error::new(415, "INVALID_REQUEST"));
    }
    let input = s.protocol.input(schema, value)?;
    let login_subject = client.filter(|_| path == "/api/auth/login").and_then(|c| {
        input["email"]
            .as_str()
            .map(|email| State::login_subject(email, &c.0))
    });
    if let Some(subject) = &login_subject
        && s.login_blocked(subject).await
    {
        return Err(Error::new(429, "RATE_LIMITED"));
    }
    let raw_cookie = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let csrf = headers
        .get("x-csrf-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let result = identity
        .call(&path, &method, raw_cookie, csrf, origin, Some(&input))
        .await?;
    let refusal = super::second_factor::refusal(result.status, &result.payload);
    // A right password that still lacks its code is neither a success nor a failure.
    if let Some(subject) = &login_subject
        && matches!(result.status, 200 | 401)
        && refusal != Some("SECOND_FACTOR_REQUIRED")
    {
        s.record_login(subject, result.status == 200).await;
    }
    if let Some(code) = refusal {
        return Err(Error::new(result.status, code));
    }
    // The password rules are told apart, by a stable code.
    if result.status == 400 {
        let code = match result.payload["error"]["code"].as_str().unwrap_or("") {
            "weak_password" => Some("WEAK_PASSWORD"),
            "password_contains_email" => Some("PASSWORD_CONTAINS_EMAIL"),
            "invalid_current_password" => Some("INVALID_CURRENT_PASSWORD"),
            "password_unchanged" => Some("PASSWORD_UNCHANGED"),
            _ => None,
        };
        if let Some(code) = code {
            return Err(Error::new(400, code));
        }
    }
    if result.status >= 400 {
        return Err(Error::new(
            if result.status >= 500 {
                503
            } else {
                result.status
            },
            if result.status == 401 {
                "UNAUTHORIZED"
            } else {
                "IDENTITY_REQUEST_REJECTED"
            },
        ));
    }
    let mut response = if path == "/api/auth/logout" {
        if result.status != 204 {
            return Err(Error::new(503, "IDENTITY_UNAVAILABLE"));
        }
        StatusCode::NO_CONTENT.into_response()
    } else {
        if result.status != 200 {
            return Err(Error::new(503, "IDENTITY_UNAVAILABLE"));
        }
        let session = identity.validate_session(result.payload)?;
        // A new password revokes the account's feed tokens.
        if path == "/api/auth/password" {
            s.service()?.revoke_own_feed_tokens(session.user.id).await?;
        }
        Json(session).into_response()
    };
    for c in result.cookies {
        response.headers_mut().append(
            header::SET_COOKIE,
            HeaderValue::from_str(&c).map_err(|_| Error::internal())?,
        );
    }
    Ok(response)
}
