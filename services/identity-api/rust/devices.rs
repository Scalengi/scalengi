//! Active sessions (backlog #68): where an account is signed in, and closing a session.
//!
//! A session describes itself on its first signed-in request, then at most once a minute:
//! its account, a random handle, when it was signed in and last seen, the browser and the
//! client address. These columns live on the session row (identity migration 004), so a
//! session that ends takes them with it. The handle is what screens show and what a close
//! names; the session identifier, the secret of the cookie, never leaves the service.
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json,
};
use serde::Serialize;
use time::OffsetDateTime;
use tower_sessions::Session;

use crate::{
    auth::{authenticate_mutation, authenticated_user, require_admin, require_allowed_origin},
    backend::{find_user_by_id, AuthBackend},
    error::ApiError,
    journal::Event,
    models::UserRecord,
    observability::Origin,
    postgres::{self, PgPool},
    security::random_token,
    session::AuthSession,
    state::AppState,
};

/// Session keys: the handle, and when and under which identifier it was last described.
const HANDLE: &str = "session_handle";
const SEEN_AT: &str = "session_seen_at";
const SEEN_ID: &str = "session_seen_id";
/// Seconds between two descriptions of a session that keeps its identifier.
const EVERY: i64 = 60;
/// Most sessions one list shows, the most recently seen first.
const MAX_LISTED: i64 = 100;

fn session_error(error: tower_sessions::session::Error) -> ApiError {
    ApiError::Internal(format!("session: {error}"))
}

fn auth_error(error: axum_login::Error<AuthBackend>) -> ApiError {
    ApiError::Internal(format!("authentication session: {error}"))
}

/// Describes a signed-in session, best effort: a failure is logged and the request goes on.
pub async fn seen(pool: &PgPool, session: &Session, user: &UserRecord, signed_in_at: i64) {
    if describe(pool, session, user, signed_in_at).await.is_err() {
        tracing::warn!("session description not recorded");
    }
}

async fn describe(
    pool: &PgPool,
    session: &Session,
    user: &UserRecord,
    signed_in_at: i64,
) -> Result<(), ApiError> {
    // A session created by this very request has no row yet: it is described next time.
    let Some(id) = session.id().map(|id| id.to_string()) else {
        return Ok(());
    };
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let last = session.get::<i64>(SEEN_AT).await.map_err(session_error)?;
    let seen_id = session
        .get::<String>(SEEN_ID)
        .await
        .map_err(session_error)?;
    if seen_id.as_deref() == Some(id.as_str()) && last.is_some_and(|at| now - at < EVERY) {
        return Ok(());
    }
    let handle = match session.get::<String>(HANDLE).await.map_err(session_error)? {
        Some(handle) => handle,
        None => uuid::Uuid::new_v4().to_string(),
    };
    let origin = Origin::current();
    // A request relayed without its origin (a live stream checking its session) keeps
    // the browser and the address already known.
    let described = postgres::query(
        "UPDATE tower_sessions \
         SET user_id = $2, handle = $3::uuid, \
         signed_in_at = coalesce(signed_in_at, to_timestamp($4)), last_seen_at = now(), \
         user_agent = coalesce($5, user_agent), client_address = coalesce($6, client_address) \
         WHERE id = $1",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(&handle)
    .bind(signed_in_at as f64)
    .bind(
        origin
            .user_agent
            .map(|text| text.chars().take(300).collect::<String>()),
    )
    .bind(origin.client_address)
    .execute(pool)
    .await?;
    if described.rows_affected() == 1 {
        session
            .insert(HANDLE, &handle)
            .await
            .map_err(session_error)?;
        session.insert(SEEN_AT, now).await.map_err(session_error)?;
        session.insert(SEEN_ID, &id).await.map_err(session_error)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSession {
    id: String,
    signed_in_at: Option<String>,
    last_seen_at: Option<String>,
    user_agent: Option<String>,
    client_address: Option<String>,
    current: bool,
}

#[derive(Serialize)]
pub struct AccountSessions {
    sessions: Vec<AccountSession>,
}

#[derive(Serialize)]
pub struct Closed {
    closed: i64,
}

type Row = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn current_handle(auth_session: &AuthSession) -> Result<Option<String>, ApiError> {
    auth_session
        .session
        .get::<String>(HANDLE)
        .await
        .map_err(session_error)
}

/// The open sessions of the signed-in account, this one marked.
pub async fn list(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<AccountSessions>, ApiError> {
    let user = authenticated_user(&auth_session).await?;
    let current = current_handle(&auth_session).await?;
    let rows: Vec<Row> = postgres::query_as(
        "SELECT handle::text, \
         to_char(signed_in_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), \
         to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), \
         user_agent, client_address \
         FROM tower_sessions \
         WHERE user_id = $1 AND handle IS NOT NULL AND expiry_date > now() \
         ORDER BY last_seen_at DESC NULLS LAST, handle \
         LIMIT $2",
    )
    .bind(&user.id)
    .bind(MAX_LISTED)
    .fetch_all(&state.pool)
    .await?;
    let sessions = rows
        .into_iter()
        .map(
            |(id, signed_in_at, last_seen_at, user_agent, client_address)| AccountSession {
                current: current.as_deref() == Some(id.as_str()),
                id,
                signed_in_at,
                last_seen_at,
                user_agent,
                client_address,
            },
        )
        .collect();
    Ok(Json(AccountSessions { sessions }))
}

/// Closes one other session of the signed-in account: its browser is signed out at its next
/// request. The current session signs out with the usual sign-out.
pub async fn close(
    State(state): State<AppState>,
    Path(handle): Path<String>,
    auth_session: AuthSession,
    headers: HeaderMap,
) -> Result<Json<Closed>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    let handle = uuid::Uuid::parse_str(&handle)
        .map_err(|_| ApiError::not_found())?
        .to_string();
    if current_handle(&auth_session).await?.as_deref() == Some(handle.as_str()) {
        return Err(ApiError::bad_request(
            "current_session",
            "Utilisez la déconnexion pour fermer cette session.",
            None,
        ));
    }
    let mut tx = state.pool.begin().await?;
    let browser: Option<Option<String>> = postgres::query_scalar(
        "DELETE FROM tower_sessions WHERE user_id = $1 AND handle = $2::uuid \
         RETURNING user_agent",
    )
    .bind(&user.id)
    .bind(&handle)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(browser) = browser else {
        return Err(ApiError::not_found());
    };
    Event::own("session.revoked", &user)
        .detail("browser", browser.unwrap_or_default())
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    Ok(Json(Closed { closed: 1 }))
}

/// Closes every other session of the signed-in account, those started before the upgrade
/// included: the account's session version changes, and this session signs in again.
pub async fn close_others(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
) -> Result<Json<Closed>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    let current = current_handle(&auth_session).await?;
    let mut tx = state.pool.begin().await?;
    let closed = close_all(&mut tx, &user.id, current.as_deref()).await?;
    Event::own("session.others_revoked", &user)
        .detail("sessions", closed)
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    let user = find_user_by_id(&state.pool, &user.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    auth_session
        .session
        .cycle_id()
        .await
        .map_err(session_error)?;
    auth_session.login(&user).await.map_err(auth_error)?;
    Ok(Json(Closed { closed }))
}

/// An instance administrator closes every session of an account, for example when someone
/// leaves or loses a laptop.
pub async fn close_account(
    State(state): State<AppState>,
    Path(id): Path<String>,
    auth_session: AuthSession,
    headers: HeaderMap,
) -> Result<Json<Closed>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    if actor.id == id {
        return Err(ApiError::forbidden(
            "Fermez vos propres sessions depuis Mon compte.",
        ));
    }
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let subject = postgres::query_as::<_, UserRecord>(
        "SELECT id, email, display_name, password_hash, auth_provider, session_version, \
         role, is_active, failed_login_attempts, locked_until, last_login_at, \
         created_at, must_change_password \
         FROM users \
         WHERE id = $1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let closed = close_all(&mut tx, &subject.id, None).await?;
    Event::new("session.revoked_by_admin")
        .by(&actor)
        .about(&subject)
        .detail("sessions", closed)
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    Ok(Json(Closed { closed }))
}

/// Removes the account's described sessions but `kept`, and changes its session version so
/// that any other session fails its next check. Returns the number of described sessions.
async fn close_all(
    tx: &mut postgres::PgConnection,
    user: &str,
    kept: Option<&str>,
) -> Result<i64, ApiError> {
    postgres::query("UPDATE users SET session_version = $2 WHERE id = $1")
        .bind(user)
        .bind(random_token())
        .execute(&mut *tx)
        .await?;
    let closed = postgres::query(
        "DELETE FROM tower_sessions \
         WHERE user_id = $1 AND expiry_date > now() AND handle IS DISTINCT FROM $2::uuid",
    )
    .bind(user)
    .bind(kept)
    .execute(&mut *tx)
    .await?;
    Ok(closed.rows_affected() as i64)
}
