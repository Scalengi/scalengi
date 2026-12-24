//! Bounded request logs: never record URLs, inputs, cookies or credential material.
use axum::{
    extract::{MatchedPath, Request},
    http::HeaderMap,
    middleware::Next,
    response::Response,
};
use tracing::Instrument;

/// Security events and chain heads stay in the output whatever the level chosen for the
/// rest, unless `RUST_LOG` names their target.
pub fn log_filter(chosen: &str) -> String {
    let filter = if chosen.trim().is_empty() {
        "scalengi_identity_api=info"
    } else {
        chosen
    };
    if filter.contains("scalengi_security") {
        filter.to_owned()
    } else {
        format!("{filter},scalengi_security=info")
    }
}

/// Where a request came from, as the Core forwards it: this service listens on the private
/// network only and the Core never relays these headers from a browser.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Origin {
    pub request_id: String,
    pub client_address: Option<String>,
    pub user_agent: Option<String>,
}

tokio::task_local! {
    static ORIGIN: Origin;
}

impl Origin {
    /// The origin of the request being served; empty for a command or a background task.
    pub fn current() -> Self {
        ORIGIN.try_with(Clone::clone).unwrap_or_default()
    }

    /// A value that does not have the expected shape is dropped, never stored as is.
    fn read(headers: &HeaderMap) -> Self {
        let text = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
        Self {
            request_id: text("x-scalengi-request-id")
                .and_then(|value| uuid::Uuid::parse_str(value).ok())
                .unwrap_or_else(uuid::Uuid::new_v4)
                .to_string(),
            client_address: text("x-scalengi-client-address")
                .filter(|value| {
                    (1..=64).contains(&value.len())
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_hexdigit() || matches!(b, b'.' | b':' | b'/'))
                })
                .map(str::to_owned),
            user_agent: text("x-scalengi-user-agent")
                .map(|value| {
                    value
                        .chars()
                        .filter(|c| !c.is_control())
                        .take(300)
                        .collect::<String>()
                })
                .filter(|value| !value.is_empty()),
        }
    }
}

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
    let origin = Origin::read(req.headers());
    let request_id = origin.request_id.clone();
    let span = tracing::info_span!("identity_request", request_id = %request_id, route, method = %req.method());
    let mut response = ORIGIN
        .scope(origin, next.run(req).instrument(span.clone()))
        .await;
    if security || response.status().is_server_error() {
        tracing::info!(parent: &span, event = "identity.request.completed", status = response.status().as_u16(), duration_ms = started.elapsed().as_millis() as u64);
    }
    if let Ok(value) = request_id.parse() {
        response.headers_mut().insert("x-request-id", value);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::Origin;
    use axum::http::HeaderMap;

    #[test]
    fn security_events_are_kept_unless_the_operator_says_otherwise() {
        assert_eq!(super::log_filter("warn"), "warn,scalengi_security=info");
        assert_eq!(
            super::log_filter(""),
            "scalengi_identity_api=info,scalengi_security=info"
        );
        assert_eq!(
            super::log_filter("warn,scalengi_security=off"),
            "warn,scalengi_security=off"
        );
    }

    #[test]
    fn a_forwarded_origin_is_bounded_and_malformed_values_are_dropped() {
        let mut headers = HeaderMap::new();
        let id = uuid::Uuid::new_v4().to_string();
        headers.insert("x-scalengi-request-id", id.parse().unwrap());
        headers.insert(
            "x-scalengi-client-address",
            "2001:db8:1:2::/64".parse().unwrap(),
        );
        headers.insert("x-scalengi-user-agent", "a".repeat(400).parse().unwrap());
        let origin = Origin::read(&headers);
        assert_eq!(origin.request_id, id);
        assert_eq!(origin.client_address.as_deref(), Some("2001:db8:1:2::/64"));
        assert_eq!(origin.user_agent.map(|value| value.len()), Some(300));

        headers.insert("x-scalengi-request-id", "forged".parse().unwrap());
        headers.insert("x-scalengi-client-address", "<script>".parse().unwrap());
        let origin = Origin::read(&headers);
        assert!(uuid::Uuid::parse_str(&origin.request_id).is_ok());
        assert_eq!(origin.client_address, None);
        assert_eq!(Origin::current(), Origin::default());
    }
}
