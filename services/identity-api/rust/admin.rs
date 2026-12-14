use crate::models::UserRecord;

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use axum_login::AuthSession;
use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    auth::{authenticate_mutation, authenticated_user, require_admin, require_allowed_origin},
    backend::{find_user_by_id, AuthBackend},
    error::ApiError,
    journal::Event,
    models::{
        AdminCreateUserInput, AdminUpdateUserInput, PublicUser, RegistrationSettingInput,
        USER_COLUMNS,
    },
    security::{
        hash_password, normalize_email, random_token, validate_auth_provider,
        validate_display_name, validate_password, validate_role,
    },
    state::AppState,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsersResponse {
    users: Vec<PublicUser>,
}

#[derive(Serialize)]
pub struct RegistrationResponse {
    enabled: bool,
}

pub async fn list_users(
    State(state): State<AppState>,
    auth_session: AuthSession<AuthBackend>,
) -> Result<Json<UsersResponse>, ApiError> {
    let user = authenticated_user(&auth_session)?;
    require_admin(&user)?;
    let mut query = crate::postgres::QueryBuilder::<crate::postgres::Postgres>::new("SELECT ");
    query
        .push(USER_COLUMNS)
        .push(" FROM users ORDER BY lower(display_name), email");
    let users = query
        .build_query_as::<UserRecord>()
        .fetch_all(&state.pool)
        .await?
        .into_iter()
        .map(PublicUser::from)
        .collect();
    Ok(Json(UsersResponse { users }))
}

pub async fn create_user(
    State(state): State<AppState>,
    auth_session: AuthSession<AuthBackend>,
    headers: HeaderMap,
    Json(body): Json<AdminCreateUserInput>,
) -> Result<(StatusCode, Json<PublicUser>), ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    let email = normalize_email(&body.email)?;
    let display_name = validate_display_name(&body.display_name)?;
    let oidc_enabled = state.oidc_service().await.is_some();
    let auth_provider = validate_auth_provider(&body.auth_provider, oidc_enabled)?.to_owned();
    let role = validate_role(&body.role)?.to_owned();
    let password_hash = password_for_provider(body.password, &email, &auth_provider).await?;
    let password_hash_set = !password_hash.is_empty();
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let user = UserRecord {
        id: Uuid::new_v4().to_string(),
        email,
        display_name,
        password_hash,
        auth_provider,
        session_version: random_token(),
        role,
        is_active: true,
        failed_login_attempts: 0,
        locked_until: None,
        last_login_at: None,
        created_at: now,
        // A password chosen by the administrator is replaced at the first sign-in.
        must_change_password: password_hash_set,
    };
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let result = crate::postgres::query(
        "INSERT INTO users(id, email, display_name, password_hash, auth_provider, \
         session_version, role, is_active, created_at, updated_at, must_change_password) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, $9, $10)",
    )
    .bind(&user.id)
    .bind(&user.email)
    .bind(&user.display_name)
    .bind(&user.password_hash)
    .bind(&user.auth_provider)
    .bind(&user.session_version)
    .bind(&user.role)
    .bind(now)
    .bind(now)
    .bind(user.must_change_password)
    .execute(&mut *tx)
    .await;
    if let Err(error) = result {
        if matches!(&error, crate::postgres::Error::Database(database) if database.is_unique_violation())
        {
            return Err(ApiError::conflict(
                "email_exists",
                "Un compte utilise déjà cette adresse e-mail.",
            ));
        }
        return Err(error.into());
    }
    Event::new("account.created")
        .by(&actor)
        .about(&user)
        .detail("role", user.role.as_str())
        .detail("signIn", user.auth_provider.as_str())
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(user.into())))
}

pub async fn update_user(
    State(state): State<AppState>,
    Path(id): Path<String>,
    auth_session: AuthSession<AuthBackend>,
    headers: HeaderMap,
    Json(body): Json<AdminUpdateUserInput>,
) -> Result<Json<PublicUser>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let current = crate::postgres::query_as::<_, UserRecord>(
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
    if actor.id == id
        && body
            .password
            .as_ref()
            .is_some_and(|password| !password.is_empty())
    {
        return Err(ApiError::forbidden(
            "Utilisez Mon compte et confirmez votre mot de passe actuel.",
        ));
    }
    if actor.id == id
        && (body.role.as_deref().is_some_and(|role| role != "admin")
            || body.is_active == Some(false)
            || body
                .auth_provider
                .as_deref()
                .is_some_and(|provider| provider != current.auth_provider))
    {
        return Err(ApiError::forbidden("Vous ne pouvez pas retirer vos propres droits, désactiver votre compte ou modifier votre méthode de connexion."));
    }
    let next_name = match body.display_name {
        Some(value) => validate_display_name(&value)?,
        None => current.display_name.clone(),
    };
    let next_role = match body.role {
        Some(value) => validate_role(&value)?.to_owned(),
        None => current.role.clone(),
    };
    let oidc_enabled = state.oidc_service().await.is_some();
    let next_provider = match body.auth_provider {
        Some(value) => validate_auth_provider(&value, oidc_enabled)?.to_owned(),
        None => current.auth_provider.clone(),
    };
    let new_password = body.password.filter(|value| !value.is_empty());
    let next_password = if next_provider == "oidc" {
        String::new()
    } else if let Some(password) = new_password.as_ref() {
        validate_password(password, &current.email)?;
        hash_password(password.clone()).await?
    } else {
        current.password_hash.clone()
    };
    if matches!(next_provider.as_str(), "local" | "both") && next_password.is_empty() {
        return Err(ApiError::bad_request(
            "password_required",
            "Un mot de passe est requis pour activer la connexion locale.",
            Some("password"),
        ));
    }
    // A password the administrator sets, or a password given to a single sign-on
    // account, is changed at the next sign-in; single sign-on alone needs none.
    let next_must_change = if next_provider == "oidc" {
        false
    } else if new_password.is_some() {
        true
    } else {
        current.must_change_password
    };
    let next_active = body.is_active.unwrap_or(current.is_active);
    let would_remove_admin =
        current.role == "admin" && current.is_active && (next_role != "admin" || !next_active);
    let session_sensitive_change = next_active != current.is_active
        || next_role != current.role
        || next_provider != current.auth_provider
        || new_password.is_some();
    let next_session_version = if session_sensitive_change {
        random_token()
    } else {
        current.session_version.clone()
    };
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut event = Event::new("account.updated")
        .by(&actor)
        .about(&current)
        .change("name", current.display_name.as_str(), next_name.as_str())
        .change("role", current.role.as_str(), next_role.as_str())
        .change("active", current.is_active, next_active)
        .change(
            "signIn",
            current.auth_provider.as_str(),
            next_provider.as_str(),
        );
    if new_password.is_some() {
        event = event.detail("passwordReset", true);
    }
    let updated = crate::postgres::query(
        "UPDATE users \
         SET display_name = $1, role = $2, is_active = $3, password_hash = $4, \
         auth_provider = $5, session_version = $6, failed_login_attempts = CASE WHEN $7 \
         THEN 0 ELSE failed_login_attempts END, locked_until = CASE WHEN $8 THEN NULL \
         ELSE locked_until END, updated_at = $9, must_change_password = $12 \
         WHERE id = $10 AND (NOT $11 OR (SELECT COUNT(*) FROM users \
         WHERE role = 'admin' AND is_active = TRUE) > 1)",
    )
    .bind(next_name)
    .bind(next_role)
    .bind(next_active)
    .bind(next_password)
    .bind(next_provider)
    .bind(next_session_version)
    .bind(next_active)
    .bind(next_active)
    .bind(now)
    .bind(&id)
    .bind(would_remove_admin)
    .bind(next_must_change)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::conflict(
            "last_admin",
            "Le dernier administrateur actif doit être conservé.",
        ));
    }
    if !event.is_empty() {
        event.write(&mut tx).await?;
    }
    tx.commit().await?;
    Ok(Json(
        find_user_by_id(&state.pool, &id)
            .await?
            .ok_or_else(ApiError::not_found)?
            .into(),
    ))
}

pub async fn delete_user(
    State(state): State<AppState>,
    Path(id): Path<String>,
    auth_session: AuthSession<AuthBackend>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    if actor.id == id {
        return Err(ApiError::forbidden(
            "Vous ne pouvez pas supprimer votre propre compte.",
        ));
    }
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let target = crate::postgres::query_as::<_, UserRecord>(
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
    if target.is_active {
        return Err(ApiError::conflict(
            "active_user",
            "Désactivez ce compte avant de le supprimer.",
        ));
    }
    crate::postgres::query("DELETE FROM users WHERE id = $1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    Event::new("account.deleted")
        .by(&actor)
        .about(&target)
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn registration_setting(
    State(state): State<AppState>,
    auth_session: AuthSession<AuthBackend>,
) -> Result<Json<RegistrationResponse>, ApiError> {
    let actor = authenticated_user(&auth_session)?;
    require_admin(&actor)?;
    let enabled = crate::postgres::query_scalar::<_, String>(
        "SELECT value FROM settings WHERE key = 'registration_enabled'",
    )
    .fetch_one(&state.pool)
    .await?
        == "true";
    Ok(Json(RegistrationResponse { enabled }))
}

pub async fn update_registration_setting(
    State(state): State<AppState>,
    auth_session: AuthSession<AuthBackend>,
    headers: HeaderMap,
    Json(body): Json<RegistrationSettingInput>,
) -> Result<Json<RegistrationResponse>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let before = crate::postgres::query_scalar::<_, String>(
        "SELECT value FROM settings WHERE key = 'registration_enabled'",
    )
    .fetch_one(&mut *tx)
    .await?
        == "true";
    crate::postgres::query("UPDATE settings SET value = $1 WHERE key = 'registration_enabled'")
        .bind(if body.enabled { "true" } else { "false" })
        .execute(&mut *tx)
        .await?;
    let event = Event::new("settings.registration_updated")
        .by(&actor)
        .change("enabled", before, body.enabled);
    if !event.is_empty() {
        event.write(&mut tx).await?;
    }
    tx.commit().await?;
    Ok(Json(RegistrationResponse {
        enabled: body.enabled,
    }))
}

async fn password_for_provider(
    password: Option<String>,
    email: &str,
    provider: &str,
) -> Result<String, ApiError> {
    let password = password.filter(|value| !value.is_empty());
    match (provider, password) {
        ("oidc", _) => Ok(String::new()),
        (_, Some(password)) => {
            validate_password(&password, email)?;
            hash_password(password).await
        }
        _ => Err(ApiError::bad_request(
            "password_required",
            "Un mot de passe est requis pour la connexion locale.",
            Some("password"),
        )),
    }
}
