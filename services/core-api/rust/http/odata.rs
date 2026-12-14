//! Transport of the read-only OData feed. A feed token authenticates here only:
//! as Bearer, or as the password of Basic authentication, which Excel and Power BI ask for.
//! Workspace routes keep refusing any `Authorization` header.
use crate::{
    application::odata::{Reply, Request as FeedRequest},
    composition::State,
};
use axum::{
    body::Body,
    extract::{Request, State as ExtractState},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;

/// Requests a minute for one feed token, whatever the address. Each request computes the
/// token's whole scope (up to 20 000 diagrams): 120 covers a Power BI or Excel refresh
/// that pages through every set, without letting one token hold the database.
const TOKEN_BUDGET: u32 = 120;
const JSON: &str = "application/json;odata.metadata=minimal;IEEE754Compatible=false;charset=utf-8";

pub(super) async fn handle(ExtractState(s): ExtractState<State>, req: Request) -> Response {
    let mut response = answer(&s, req).await;
    response
        .headers_mut()
        .insert("odata-version", HeaderValue::from_static("4.0"));
    response
}

async fn answer(s: &State, req: Request) -> Response {
    let Some(secret) = credential(req.headers()) else {
        return unauthorized();
    };
    let (Ok(service), Some(origin)) = (s.service(), super::site(s, req.headers())) else {
        return failure(500, "INTERNAL_ERROR", "INTERNAL_ERROR");
    };
    let principal = match service.odata_principal(&secret).await {
        Ok(Some(principal)) => principal,
        Ok(None) => return unauthorized(),
        Err(_) => return failure(503, "UNAVAILABLE", "UNAVAILABLE"),
    };
    if s.limit(format!("odata:{}", principal.token), TOKEN_BUDGET)
        .await
        .is_err()
    {
        return limited();
    }
    let path = req
        .uri()
        .path()
        .strip_prefix("/odata/v1")
        .unwrap_or("")
        .trim_start_matches('/');
    let query = req.uri().query().unwrap_or("");
    let maxpagesize = req
        .headers()
        .get_all("prefer")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(crate::application::odata::preferred_page_size);
    let reply = service
        .odata(
            principal,
            FeedRequest {
                path,
                query,
                origin: origin.trim_end_matches('/'),
                maxpagesize,
            },
        )
        .await;
    match reply {
        Reply::Json(value) => {
            let mut response = body(StatusCode::OK, JSON, value.to_string());
            if let Some(size) = maxpagesize.filter(|_| value.get("value").is_some())
                && let Ok(applied) = HeaderValue::from_str(&format!("odata.maxpagesize={size}"))
            {
                response.headers_mut().insert("preference-applied", applied);
            }
            response
        }
        Reply::Xml(xml) => body(StatusCode::OK, "application/xml;charset=utf-8", xml),
        Reply::Count(n) => body(StatusCode::OK, "text/plain;charset=utf-8", n.to_string()),
        Reply::NoContent => StatusCode::NO_CONTENT.into_response(),
        Reply::Failure { status: 401, .. } => unauthorized(),
        Reply::Failure {
            status,
            code,
            message,
        } => failure(status, code, &message),
    }
}

pub(super) fn feed_path(path: &str) -> bool {
    path == "/odata/v1" || path.starts_with("/odata/v1/")
}

/// The OData error of a spent budget, for the token as for the address envelope.
pub(super) fn limited() -> Response {
    let mut response = failure(429, "RATE_LIMITED", "Too many requests, retry in a minute");
    let headers = response.headers_mut();
    headers.insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
    headers.insert("odata-version", HeaderValue::from_static("4.0"));
    response
}

fn body(status: StatusCode, content_type: &'static str, text: String) -> Response {
    let mut response = (status, Body::from(text)).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    response
}

/// OData JSON error. Built here rather than from `Error`, whose body the security layer
/// replaces with the API's own error shape.
fn failure(status: u16, code: &str, message: &str) -> Response {
    let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    body(
        status,
        JSON,
        json!({"error": {"code": code, "message": message}}).to_string(),
    )
}

/// A refused credential never says why; both schemes are offered.
fn unauthorized() -> Response {
    let mut response = failure(401, "UNAUTHORIZED", "A valid feed token is required");
    let headers = response.headers_mut();
    headers.append(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Basic realm=\"Scalengi OData\", charset=\"UTF-8\""),
    );
    headers.append(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"Scalengi OData\""),
    );
    response
}

/// The feed token of `Authorization: Bearer <token>` or `Basic base64(name:token)`.
fn credential(headers: &HeaderMap) -> Option<String> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    let (scheme, rest) = value.trim().split_once(' ')?;
    let rest = rest.trim();
    if scheme.eq_ignore_ascii_case("Bearer") {
        Some(rest.to_owned())
    } else if scheme.eq_ignore_ascii_case("Basic") {
        let decoded = String::from_utf8(base64(rest)?).ok()?;
        let (_, password) = decoded.split_once(':')?;
        Some(password.to_owned())
    } else {
        None
    }
}

/// Standard base64 with padding, as Basic authentication sends it.
fn base64(input: &str) -> Option<Vec<u8>> {
    fn digit(c: u8) -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    }
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) || bytes.len() > 1024 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for (index, chunk) in bytes.chunks(4).enumerate() {
        let last = index == bytes.len() / 4 - 1;
        let padding = chunk.iter().rev().take_while(|c| **c == b'=').count();
        if padding > 2 || (padding > 0 && !last) {
            return None;
        }
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            let value = if i >= 4 - padding { 0 } else { digit(*c)? };
            n = (n << 6) | value;
        }
        let decoded = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&decoded[..3 - padding]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::{base64, credential, feed_path, limited};
    use axum::http::{HeaderMap, HeaderValue, header};

    fn headers(values: &[&'static str]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for v in values {
            map.append(header::AUTHORIZATION, HeaderValue::from_static(v));
        }
        map
    }

    #[test]
    fn feed_tokens_arrive_as_bearer_or_basic_password() {
        assert_eq!(
            credential(&headers(&["Bearer sgo_abc"])).as_deref(),
            Some("sgo_abc")
        );
        // "me@example.com:sgo_abc"
        assert_eq!(
            credential(&headers(&["Basic bWVAZXhhbXBsZS5jb206c2dvX2FiYw=="])).as_deref(),
            Some("sgo_abc")
        );
        // ":sgo_abc" (empty user name)
        assert_eq!(
            credential(&headers(&["basic OnNnb19hYmM="])).as_deref(),
            Some("sgo_abc")
        );
        assert_eq!(credential(&headers(&["Basic bm9jb2xvbg=="])), None);
        assert_eq!(credential(&headers(&["Digest x"])), None);
        assert_eq!(credential(&headers(&["Bearer a", "Bearer b"])), None);
        assert_eq!(credential(&HeaderMap::new()), None);
    }

    #[test]
    fn spent_budgets_answer_in_odata_shape() {
        let response = limited();
        assert_eq!(response.status(), 429);
        assert_eq!(response.headers()[header::RETRY_AFTER], "60");
        assert_eq!(response.headers()["odata-version"], "4.0");
        assert!(feed_path("/odata/v1") && feed_path("/odata/v1/Diagrams"));
        assert!(!feed_path("/odata/v10") && !feed_path("/api/v1/odata/tokens"));
        assert_eq!(
            super::super::budgets::network("/odata/v1/Diagrams", "GET").maximum,
            3000
        );
    }

    #[test]
    fn base64_follows_the_standard_alphabet() {
        assert_eq!(base64("TWFu").as_deref(), Some(&b"Man"[..]));
        assert_eq!(base64("TWE=").as_deref(), Some(&b"Ma"[..]));
        assert_eq!(base64("TQ==").as_deref(), Some(&b"M"[..]));
        assert_eq!(base64("TQ=="), Some(b"M".to_vec()));
        for bad in ["", "TQ=", "T===", "TQ==TWFu", "TW-u", "TWFu\n"] {
            assert_eq!(base64(bad), None, "{bad:?}");
        }
    }
}
