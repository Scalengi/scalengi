//! A session ends after an absolute age, even when it stays active. The
//! inactivity expiry alone let an open tab keep one session for weeks.
use axum::{
    extract::{Request, State},
    middleware::Next,
    response::Response,
};
use time::OffsetDateTime;

use crate::session::AuthSession;

/// Session key of the first request seen signed in, in Unix seconds.
const SIGNED_IN_AT: &str = "signed_in_at";
const DEFAULT_DAYS: i64 = 7;

/// `SCALENGI_AUTH_SESSION_MAX_DAYS`, 1 to 90 days, 7 by default.
pub fn max_age_seconds() -> Result<i64, String> {
    parse(
        std::env::var("SCALENGI_AUTH_SESSION_MAX_DAYS")
            .ok()
            .as_deref(),
    )
}

fn parse(value: Option<&str>) -> Result<i64, String> {
    let days = match value {
        None => DEFAULT_DAYS,
        Some(value) => value
            .trim()
            .parse::<i64>()
            .ok()
            .filter(|days| (1..=90).contains(days))
            .ok_or("SCALENGI_AUTH_SESSION_MAX_DAYS doit être un nombre de jours entre 1 et 90")?,
    };
    Ok(days * 86_400)
}

#[derive(Clone)]
pub struct Limits {
    pub max_age: i64,
    pub pool: crate::postgres::PgPool,
}

/// Whether a session first seen signed in at `since` is too old at `now`.
fn expired(since: i64, now: i64, max_age: i64) -> bool {
    now.saturating_sub(since) > max_age
}

/// Stamps a signed-in session once, then signs it out past the maximum age. The handler
/// then sees an anonymous session; reading the clock or the session failing also signs out.
pub async fn enforce(State(limits): State<Limits>, request: Request, next: Next) -> Response {
    if let Some(auth_session) = AuthSession::of(request.extensions())
        && let Some(user) = auth_session.user().await
    {
        let now = OffsetDateTime::now_utc().unix_timestamp();
        let since = match auth_session.session.get::<i64>(SIGNED_IN_AT).await {
            Ok(Some(since)) if !expired(since, now, limits.max_age) => Some(since),
            Ok(Some(_)) | Err(_) => None,
            Ok(None) => auth_session
                .session
                .insert(SIGNED_IN_AT, now)
                .await
                .is_ok()
                .then_some(now),
        };
        if let Some(since) = since {
            crate::devices::seen(&limits.pool, &auth_session.session, &user, since).await;
        } else {
            let _ = auth_session.logout().await;
            crate::journal::Event::own("session.expired", &user)
                .record(&limits.pool)
                .await;
        }
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::{expired, parse};

    #[test]
    fn maximum_age_is_bounded_and_defaults_to_a_week() {
        assert_eq!(parse(None), Ok(7 * 86_400));
        assert_eq!(parse(Some("30")), Ok(30 * 86_400));
        assert!(parse(Some("0")).is_err());
        assert!(parse(Some("91")).is_err());
        assert!(parse(Some("week")).is_err());
    }

    #[test]
    fn a_session_expires_only_past_its_age() {
        assert!(!expired(1_000, 1_000 + 86_400, 86_400));
        assert!(expired(1_000, 1_001 + 86_400, 86_400));
        assert!(!expired(1_000, 0, 86_400));
    }
}
