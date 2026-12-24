use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
};
use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    backend::{AuthBackend, find_user_by_id},
    error::ApiError,
    journal::{Event, refused_sign_in},
    models::{Credentials, PasswordInput, ProfileInput, PublicUser, RegisterInput, UserRecord},
    oidc::PublicOidcConfig,
    security::{
        constant_time_value_matches, hash_password, normalize_email, random_token,
        validate_display_name, validate_password, verify_password,
    },
    session::AuthSession,
    state::AppState,
};

const CSRF_SESSION_KEY: &str = "csrf_token";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapResponse {
    pub has_accounts: bool,
    pub registration_enabled: bool,
    pub installation_profile: crate::config::InstallationProfile,
    pub oidc: PublicOidcConfig,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionResponse {
    pub user: SessionUser,
    pub csrf_token: String,
    pub installation_profile: crate::config::InstallationProfile,
}

/// The signed-in account, and what it must do before anything else.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUser {
    #[serde(flatten)]
    account: PublicUser,
    must_enrol_second_factor: bool,
}

pub async fn administration_access(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user = authenticated_user(&auth_session).await?;
    Ok(Json(
        serde_json::json!({"canManageIdentity": user.role == "admin", "canLinkSso": state.oidc_service().await.is_some() && matches!(user.auth_provider.as_str(), "local" | "both")}),
    ))
}

pub async fn bootstrap(State(state): State<AppState>) -> Result<Json<BootstrapResponse>, ApiError> {
    let has_accounts = crate::postgres::query_scalar::<_, i64>("SELECT COUNT(*) FROM users")
        .fetch_one(&state.pool)
        .await?
        > 0;
    let registration_enabled = local_login_enabled(&state).await
        && (!has_accounts || setting_enabled(&state, "registration_enabled").await?);
    Ok(Json(BootstrapResponse {
        has_accounts,
        registration_enabled,
        installation_profile: state.config.installation_profile,
        oidc: PublicOidcConfig::from_state(&state).await,
    }))
}

pub async fn register(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<RegisterInput>,
) -> Result<Json<SessionResponse>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    if !local_login_enabled(&state).await {
        return Err(ApiError::forbidden(
            "La création de comptes locaux est désactivée.",
        ));
    }
    // Decided before any expensive work: a refused request never reaches Argon2.
    let bootstrap = registration_admission(&state, body.setup_token.as_deref()).await?;
    let email = normalize_email(&body.email)?;
    let display_name = validate_display_name(&body.display_name)?;
    validate_password(&body.password, &email)?;
    let password_hash = {
        let _slot = state.registration.try_acquire()?;
        hash_password(body.password).await?
    };
    let now = OffsetDateTime::now_utc().unix_timestamp();

    let mut transaction = crate::db::administration(&state.pool).await?;
    let first_account = crate::postgres::query(
        "UPDATE settings \
         SET value = 'true' \
         WHERE key = 'bootstrap_claimed' AND value = 'false'",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected()
        == 1;
    if first_account && !bootstrap {
        // The claim flag never reverts, so only a verified token can reach this claim.
        transaction.rollback().await?;
        return Err(setup_token_refused());
    }
    if !first_account {
        let enabled = crate::postgres::query_scalar::<_, String>(
            "SELECT value FROM settings WHERE key = 'registration_enabled'",
        )
        .fetch_one(&mut *transaction)
        .await?
            == "true";
        if !enabled {
            transaction.rollback().await?;
            return Err(ApiError::forbidden("L’inscription libre est désactivée."));
        }
    }

    let id = Uuid::new_v4().to_string();
    let role = if first_account { "admin" } else { "member" };
    let inserted = crate::postgres::query(
        "INSERT INTO users(id, email, display_name, password_hash, auth_provider, \
         session_version, role, is_active, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, 'local', $5, $6, TRUE, $7, $8)",
    )
    .bind(&id)
    .bind(&email)
    .bind(&display_name)
    .bind(&password_hash)
    .bind(random_token())
    .bind(role)
    .bind(now)
    .bind(now)
    .execute(&mut *transaction)
    .await;
    if let Err(error) = inserted {
        transaction.rollback().await?;
        if is_unique_violation(&error) {
            return Err(ApiError::conflict(
                "email_exists",
                "Un compte utilise déjà cette adresse e-mail.",
            ));
        }
        return Err(error.into());
    }
    let user = crate::backend::find_user_in(&mut transaction, &id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Event::own("account.registered", &user)
        .detail("role", role)
        .write(&mut transaction)
        .await?;
    transaction.commit().await?;
    if auth_session.user().await.is_some() {
        auth_session
            .session
            .cycle_id()
            .await
            .map_err(session_error)?;
    }
    auth_session.login(&user).await.map_err(auth_error)?;
    crate::second_factor::signed_in_with(&auth_session, "password").await?;
    Event::own("signin.succeeded", &user)
        .detail("method", "registration")
        .record(&state.pool)
        .await;
    session_response(&state, &auth_session, user).await
}

/// Returns whether this request may claim the first administrator account.
async fn registration_admission(
    state: &AppState,
    setup_token: Option<&str>,
) -> Result<bool, ApiError> {
    if !setting_enabled(state, "bootstrap_claimed").await? {
        let valid = state
            .config
            .bootstrap_token
            .as_deref()
            .zip(setup_token)
            .is_some_and(|(expected, supplied)| constant_time_value_matches(expected, supplied));
        return if valid {
            Ok(true)
        } else {
            Err(setup_token_refused())
        };
    }
    if !setting_enabled(state, "registration_enabled").await? {
        return Err(ApiError::forbidden("L’inscription libre est désactivée."));
    }
    Ok(false)
}

fn setup_token_refused() -> ApiError {
    ApiError::forbidden("Un jeton d’installation valide est requis pour créer le premier compte.")
}

pub async fn login(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<Credentials>,
) -> Result<Json<SessionResponse>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    if !local_login_enabled(&state).await {
        if let Ok(email) = normalize_email(&body.email) {
            let event = Event::refused("signin.failed", "password_sign_in_disabled")
                .about_address(&email)
                .detail("method", "password");
            refused_sign_in(event, &state.pool).await;
        }
        return Err(invalid_credentials());
    }
    let user = auth_session
        .authenticate(body)
        .await
        .map_err(auth_error)?
        .ok_or_else(invalid_credentials)?;
    if auth_session.user().await.is_some() {
        auth_session
            .session
            .cycle_id()
            .await
            .map_err(session_error)?;
    }
    auth_session.login(&user).await.map_err(auth_error)?;
    crate::second_factor::signed_in_with(&auth_session, "password").await?;
    Event::own("signin.succeeded", &user)
        .detail("method", "password")
        .record(&state.pool)
        .await;
    session_response(&state, &auth_session, user).await
}

pub async fn me(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<SessionResponse>, ApiError> {
    let user = authenticated_user(&auth_session).await?;
    session_response(&state, &auth_session, user).await
}

pub async fn logout(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    require_allowed_origin(&state, &headers)?;
    authenticate_mutation(&auth_session, &headers).await?;
    let actor = authenticated_user(&auth_session).await?;
    auth_session.logout().await.map_err(auth_error)?;
    Event::own("session.signed_out", &actor)
        .record(&state.pool)
        .await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn update_profile(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<ProfileInput>,
) -> Result<Json<SessionResponse>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let current = authenticate_mutation(&auth_session, &headers).await?;
    let display_name = validate_display_name(&body.display_name)?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut tx = state.pool.begin().await?;
    crate::postgres::query("UPDATE users SET display_name = $1, updated_at = $2 WHERE id = $3")
        .bind(&display_name)
        .bind(now)
        .bind(&current.id)
        .execute(&mut *tx)
        .await?;
    if display_name != current.display_name {
        Event::own("account.updated", &current)
            .change("name", current.display_name.as_str(), display_name.as_str())
            .write(&mut tx)
            .await?;
    }
    tx.commit().await?;
    let user = find_user_by_id(&state.pool, &current.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    session_response(&state, &auth_session, user).await
}

const PASSWORD_FAILURES: &str = "password_failures";
const MAX_PASSWORD_FAILURES: i64 = 5;

/// Asks a signed-in person for their password again. A held session must not guess it
/// freely: failures count toward the account lock, and the session ends after five.
/// `refused` is the event a wrong password records.
pub async fn require_current_password(
    state: &AppState,
    auth_session: &AuthSession,
    current: &UserRecord,
    password: String,
    refused: &'static str,
) -> Result<(), ApiError> {
    if !verify_password(password, current.password_hash.clone()).await {
        // A held session must not guess the current password
        // freely. Failures count toward the account lock, and a session ends after five.
        let failures = auth_session
            .session
            .get::<i64>(PASSWORD_FAILURES)
            .await
            .map_err(session_error)?
            .unwrap_or(0)
            + 1;
        Event::refused(refused, "wrong_password")
            .by(current)
            .about(current)
            .record(&state.pool)
            .await;
        crate::backend::record_failed_password(&state.pool, current).await?;
        if failures >= MAX_PASSWORD_FAILURES {
            auth_session.logout().await.map_err(auth_error)?;
            Event::refused("session.closed", "too_many_wrong_passwords")
                .about(current)
                .record(&state.pool)
                .await;
            return Err(ApiError::unauthorized());
        }
        auth_session
            .session
            .insert(PASSWORD_FAILURES, failures)
            .await
            .map_err(session_error)?;
        return Err(ApiError::bad_request(
            "invalid_current_password",
            "Le mot de passe actuel est incorrect.",
            Some("currentPassword"),
        ));
    }
    Ok(())
}

pub async fn change_password(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<PasswordInput>,
) -> Result<Json<SessionResponse>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let current = authenticate_mutation(&auth_session, &headers).await?;
    if !matches!(current.auth_provider.as_str(), "local" | "both")
        || current.password_hash.is_empty()
    {
        return Err(ApiError::bad_request(
            "sso_managed_password",
            "Ce compte est géré par le fournisseur SSO.",
            None,
        ));
    }
    require_current_password(
        &state,
        &auth_session,
        &current,
        body.current_password,
        "password.change_failed",
    )
    .await?;
    validate_password(&body.new_password, &current.email)?;
    // A forced change must replace the password the administrator gave.
    if verify_password(body.new_password.clone(), current.password_hash.clone()).await {
        return Err(ApiError::bad_request(
            "password_unchanged",
            "Choisissez un mot de passe différent de l’actuel.",
            Some("newPassword"),
        ));
    }
    let password_hash = hash_password(body.new_password).await?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut tx = state.pool.begin().await?;
    let updated = crate::postgres::query(
        "UPDATE users \
         SET password_hash = $1, session_version = $2, failed_login_attempts = 0, \
         locked_until = NULL, must_change_password = FALSE, updated_at = $3 \
         WHERE id = $4 AND session_version = $5 AND is_active",
    )
    .bind(password_hash)
    .bind(random_token())
    .bind(now)
    .bind(&current.id)
    .bind(&current.session_version)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(ApiError::unauthorized());
    }
    Event::own("password.changed", &current)
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    let user = find_user_by_id(&state.pool, &current.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    // Rotate the current identifier too; all other sessions fail their auth-hash check.
    auth_session
        .session
        .cycle_id()
        .await
        .map_err(session_error)?;
    auth_session.login(&user).await.map_err(auth_error)?;
    auth_session
        .session
        .remove::<i64>(PASSWORD_FAILURES)
        .await
        .map_err(session_error)?;
    session_response(&state, &auth_session, user).await
}

pub async fn authenticate_mutation(
    auth_session: &AuthSession,
    headers: &HeaderMap,
) -> Result<UserRecord, ApiError> {
    let user = authenticated_user(auth_session).await?;
    let expected = auth_session
        .session
        .get::<String>(CSRF_SESSION_KEY)
        .await
        .map_err(session_error)?
        .ok_or_else(ApiError::unauthorized)?;
    let supplied = headers
        .get("x-csrf-token")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if supplied.is_empty() || !constant_time_value_matches(&expected, supplied) {
        return Err(ApiError::forbidden(
            "Jeton de sécurité invalide. Rechargez la page.",
        ));
    }
    Ok(user)
}

pub async fn authenticated_user(auth_session: &AuthSession) -> Result<UserRecord, ApiError> {
    auth_session.user().await.ok_or_else(ApiError::unauthorized)
}

pub fn require_admin(user: &UserRecord) -> Result<(), ApiError> {
    if user.role != "admin" {
        return Err(ApiError::forbidden("Droits administrateur requis."));
    }
    Ok(())
}

pub async fn ensure_csrf_token(auth_session: &AuthSession) -> Result<String, ApiError> {
    if let Some(token) = auth_session
        .session
        .get::<String>(CSRF_SESSION_KEY)
        .await
        .map_err(session_error)?
    {
        return Ok(token);
    }
    let token = random_token();
    auth_session
        .session
        .insert(CSRF_SESSION_KEY, token.clone())
        .await
        .map_err(session_error)?;
    Ok(token)
}

pub fn require_allowed_origin(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
    else {
        return Ok(());
    };
    if state
        .config
        .allowed_origins
        .iter()
        .any(|allowed| allowed == origin)
    {
        return Ok(());
    }
    Err(ApiError::forbidden("Origine de requête non autorisée."))
}

async fn session_response(
    state: &AppState,
    auth_session: &AuthSession,
    user: UserRecord,
) -> Result<Json<SessionResponse>, ApiError> {
    let must_enrol_second_factor =
        crate::second_factor::must_enrol(state, auth_session, &user).await?;
    Ok(Json(SessionResponse {
        user: SessionUser {
            account: user.into(),
            must_enrol_second_factor,
        },
        csrf_token: ensure_csrf_token(auth_session).await?,
        installation_profile: state.config.installation_profile,
    }))
}

async fn local_login_enabled(state: &AppState) -> bool {
    state
        .oidc_service()
        .await
        .is_none_or(|service| service.config.local_login_enabled)
}

fn invalid_credentials() -> ApiError {
    ApiError::Client {
        status: StatusCode::UNAUTHORIZED,
        code: "invalid_credentials",
        message: "Adresse e-mail ou mot de passe incorrect.".into(),
        field: None,
    }
}

async fn setting_enabled(state: &AppState, key: &str) -> Result<bool, ApiError> {
    Ok(
        crate::postgres::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
            .bind(key)
            .fetch_one(&state.pool)
            .await?
            == "true",
    )
}

fn is_unique_violation(error: &crate::postgres::Error) -> bool {
    matches!(error, crate::postgres::Error::Database(database) if database.is_unique_violation())
}

fn session_error(error: tower_sessions::session::Error) -> ApiError {
    ApiError::Internal(format!("session: {error}"))
}

fn auth_error(error: axum_login::Error<AuthBackend>) -> ApiError {
    match error {
        // The backend's own refusals, such as a missing second factor, are for the person.
        axum_login::Error::Backend(refusal @ ApiError::Client { .. }) => refusal,
        error => ApiError::Internal(format!("authentication session: {error}")),
    }
}
