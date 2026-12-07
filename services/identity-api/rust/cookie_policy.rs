//! tower-sessions removal cookies omit security attributes; emit the same policy as live cookies.
use axum::{
    extract::{Request, State},
    http::{header, HeaderValue},
    middleware::Next,
    response::Response,
};

pub async fn normalize(State(secure): State<bool>, request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let values = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .cloned()
        .collect::<Vec<_>>();
    if !values.is_empty() {
        response.headers_mut().remove(header::SET_COOKIE);
        for value in values {
            response
                .headers_mut()
                .append(header::SET_COOKIE, removal(value, secure));
        }
    }
    response
}

fn removal(value: HeaderValue, secure: bool) -> HeaderValue {
    let name = if secure {
        "__Host-scalengi_session"
    } else {
        "scalengi_session"
    };
    let Ok(text) = value.to_str() else {
        return value;
    };
    let mut parts = text.split(';');
    let pair = parts.next().unwrap_or_default();
    let attrs = parts
        .map(|part| part.trim().to_ascii_lowercase())
        .collect::<Vec<_>>();
    if pair != format!("{name}=")
        || !attrs.iter().any(|attr| attr == "max-age=0")
        || !attrs.iter().any(|attr| attr == "path=/")
        || attrs.iter().any(|attr| attr.starts_with("domain="))
    {
        return value;
    }
    HeaderValue::from_str(&format!(
        "{name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{}",
        if secure { "; Secure" } else { "" }
    ))
    .unwrap_or(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn contract_removal_cookie_preserves_security_and_ignores_live_credentials() {
        for (secure, name) in [
            (false, "scalengi_session"),
            (true, "__Host-scalengi_session"),
        ] {
            let value = HeaderValue::from_str(&format!("{name}=; Path=/; Max-Age=0")).unwrap();
            let normalized = removal(value, secure);
            let text = normalized.to_str().unwrap();
            assert!(text.contains("HttpOnly") && text.contains("SameSite=Lax"));
            assert_eq!(text.contains("Secure"), secure);
        }
        for value in [
            "scalengi_session=padded=; Path=/; Max-Age=0",
            "scalengi_session=; Domain=evil.example; Path=/; Max-Age=0",
            "unrelated=; Path=/; Max-Age=0",
        ] {
            let header = HeaderValue::from_str(value).unwrap();
            assert_eq!(removal(header.clone(), false), header);
        }
    }
}
