use std::sync::Arc;

use crate::oidc_transport::OidcTransport;
use crate::postgres::{Postgres, Transaction};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::Redirect,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use oauth2::{
    AuthorizationCode, CsrfToken, PkceCodeChallenge, PkceCodeVerifier, Scope, TokenResponse,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    auth::{
        authenticate_mutation, authenticated_user, ensure_csrf_token, require_admin,
        require_allowed_origin,
    },
    backend::{AuthBackend, find_user_by_id},
    config::OidcConfig,
    error::ApiError,
    journal::{Event, refused_sign_in},
    models::UserRecord,
    security::{constant_time_value_matches, normalize_email, random_token, verify_password},
    session::AuthSession,
    state::AppState,
};

const FLOW_SESSION_KEY: &str = "oidc.pending_flow";
const FLOW_MAX_AGE_SECONDS: i64 = 10 * 60;
const SETTINGS_KEY: &str = "oidc_configuration";
const ADMIN_SSO_PROOF_KEY: &str = "oidc.authority_proof";

#[derive(Clone)]
pub struct OidcService {
    transport: OidcTransport,
    pub config: OidcConfig,
    issuer: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicOidcConfig {
    pub enabled: bool,
    pub provider_name: Option<String>,
    pub local_login_enabled: bool,
    pub jit_provisioning: bool,
    pub end_session_url: Option<String>,
}

impl PublicOidcConfig {
    pub async fn from_state(state: &AppState) -> Self {
        match state.oidc_service().await {
            Some(service) => Self {
                enabled: true,
                provider_name: Some(service.config.provider_name.clone()),
                local_login_enabled: service.config.local_login_enabled,
                jit_provisioning: service.config.jit_provisioning,
                end_session_url: service.config.end_session_url.clone(),
            },
            None => Self {
                enabled: false,
                provider_name: None,
                local_login_enabled: true,
                jit_provisioning: false,
                end_session_url: None,
            },
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OidcSettings {
    pub enabled: bool,
    pub provider_name: String,
    pub issuer_url: String,
    pub client_id: String,
    pub redirect_url: String,
    pub allowed_domains: Vec<String>,
    pub allow_any_domain: bool,
    pub jit_provisioning: bool,
    pub local_login_enabled: bool,
    pub require_verified_email: bool,
    pub bootstrap_admin_email: Option<String>,
    pub end_session_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminOidcSettings {
    #[serde(flatten)]
    pub settings: OidcSettings,
    pub client_secret_configured: bool,
    pub source: &'static str,
}

impl OidcSettings {
    fn from_runtime(config: &OidcConfig) -> Self {
        Self {
            enabled: true,
            provider_name: config.provider_name.clone(),
            issuer_url: config.issuer_url.clone(),
            client_id: config.client_id.clone(),
            redirect_url: config.redirect_url.clone(),
            allowed_domains: config.allowed_domains.clone(),
            allow_any_domain: config.allow_any_domain,
            jit_provisioning: config.jit_provisioning,
            local_login_enabled: config.local_login_enabled,
            require_verified_email: config.require_verified_email,
            bootstrap_admin_email: config.bootstrap_admin_email.clone(),
            end_session_url: config.end_session_url.clone(),
        }
    }

    fn disabled() -> Self {
        Self {
            enabled: false,
            provider_name: "SSO d’entreprise".into(),
            issuer_url: String::new(),
            client_id: String::new(),
            redirect_url: String::new(),
            allowed_domains: Vec::new(),
            allow_any_domain: false,
            jit_provisioning: false,
            local_login_enabled: true,
            require_verified_email: true,
            bootstrap_admin_email: None,
            end_session_url: None,
        }
    }

    fn validated(
        mut self,
        client_secret: Option<&str>,
    ) -> Result<(Self, Option<OidcConfig>), ApiError> {
        self.provider_name = required_text("providerName", self.provider_name, 100)?;
        self.issuer_url = self.issuer_url.trim().to_owned();
        self.client_id = self.client_id.trim().to_owned();
        self.redirect_url = self.redirect_url.trim().to_owned();
        self.allowed_domains = normalize_domains(self.allowed_domains)?;
        self.bootstrap_admin_email = normalized_optional_email(self.bootstrap_admin_email)?;
        self.end_session_url =
            normalized_optional_text("endSessionUrl", self.end_session_url, 2048)?;
        if !self.enabled {
            return Ok((self, None));
        }
        self.issuer_url = required_text("issuerUrl", self.issuer_url, 2048)?;
        self.client_id = required_text("clientId", self.client_id, 512)?;
        self.redirect_url = required_text("redirectUrl", self.redirect_url, 2048)?;
        if self.allowed_domains.is_empty() && !self.allow_any_domain {
            return Err(ApiError::bad_request(
                "oidc_domain_required",
                "Ajoutez au moins un domaine autorisé ou autorisez explicitement tous les domaines.",
                Some("allowedDomains"),
            ));
        }
        if !self.local_login_enabled && self.bootstrap_admin_email.is_none() {
            return Err(ApiError::bad_request(
                "oidc_bootstrap_admin_required",
                "Une adresse d’administrateur initial est requise avant de désactiver la connexion locale.",
                Some("bootstrapAdminEmail"),
            ));
        }
        let client_secret = client_secret.filter(|value| !value.trim().is_empty()).ok_or_else(|| {
            ApiError::bad_request(
                "oidc_client_secret_missing",
                "Le secret client doit être injecté dans SCALENGI_OIDC_CLIENT_SECRET avant d’activer le SSO.",
                None,
            )
        })?;
        let config = OidcConfig {
            issuer_url: self.issuer_url.clone(),
            client_id: self.client_id.clone(),
            client_secret: client_secret.to_owned(),
            redirect_url: self.redirect_url.clone(),
            provider_name: self.provider_name.clone(),
            allowed_domains: self.allowed_domains.clone(),
            allow_any_domain: self.allow_any_domain,
            jit_provisioning: self.jit_provisioning,
            local_login_enabled: self.local_login_enabled,
            require_verified_email: self.require_verified_email,
            bootstrap_admin_email: self.bootstrap_admin_email.clone(),
            end_session_url: self.end_session_url.clone(),
        };
        validate_oidc_config(&config).map_err(|message| {
            ApiError::bad_request("oidc_configuration_invalid", message, None)
        })?;
        Ok((self, Some(config)))
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct PendingFlow {
    #[serde(default)]
    provider_binding: String,
    #[serde(default)]
    link_account: Option<LinkAccount>,
    state: String,
    nonce: String,
    pkce_verifier: String,
    return_to: String,
    created_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct LinkAccount {
    id: String,
    session_version: String,
}

#[derive(Serialize, Deserialize)]
struct AuthorityProof {
    user_id: String,
    session_version: String,
    binding: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkInput {
    current_password: String,
}

pub async fn link_account(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(input): Json<LinkInput>,
) -> Result<Json<serde_json::Value>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    let local = matches!(user.auth_provider.as_str(), "local" | "both");
    if !local || !verify_password(input.current_password, user.password_hash.clone()).await {
        if local {
            Event::refused("account.sso_link_failed", "wrong_password")
                .by(&user)
                .about(&user)
                .record(&state.pool)
                .await;
            // Another way to guess the password from a held session: same lock.
            crate::backend::record_failed_password(&state.pool, &user).await?;
        }
        return Err(ApiError::forbidden(
            "Confirmez votre mot de passe local pour lier ce compte.",
        ));
    }
    let target = begin_flow(
        &state,
        &auth_session,
        "/#settings/profile".into(),
        Some(LinkAccount {
            id: user.id,
            session_version: user.session_version,
        }),
    )
    .await?;
    Ok(Json(serde_json::json!({"authorizationUrl":target})))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartQuery {
    return_to: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    iss: Option<String>,
}

impl OidcService {
    fn binding(&self) -> Result<String, ApiError> {
        provider_binding(&self.config)
    }
    pub async fn discover(config: OidcConfig) -> Result<Self, String> {
        validate_oidc_config(&config)?;
        let transport = OidcTransport::discover(&config).await?;
        Ok(Self {
            issuer: config.issuer_url.clone(),
            transport,
            config,
        })
    }

    #[cfg(test)]
    pub fn for_test(config: OidcConfig) -> Self {
        Self {
            issuer: config.issuer_url.clone(),
            transport: OidcTransport::for_test(&config),
            config,
        }
    }
}

fn provider_binding(config: &OidcConfig) -> Result<String, ApiError> {
    let public = serde_json::to_vec(&OidcSettings::from_runtime(config))
        .map_err(|_| ApiError::Internal("OIDC binding unavailable".into()))?;
    let mut digest = Sha256::new();
    digest.update(public);
    digest.update(config.client_secret.as_bytes());
    Ok(URL_SAFE_NO_PAD.encode(digest.finalize()))
}

fn authority_binding(config: &OidcConfig) -> Result<String, ApiError> {
    let bytes = serde_json::to_vec(&(&config.issuer_url, &config.client_id, &config.client_secret))
        .map_err(|_| ApiError::Internal("OIDC authority unavailable".into()))?;
    Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(bytes)))
}

pub async fn initialize_service(
    pool: &crate::postgres::PgPool,
    environment_config: Option<OidcConfig>,
    client_secret: Option<&str>,
) -> Result<Option<Arc<OidcService>>, String> {
    let stored =
        crate::postgres::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
            .bind(SETTINGS_KEY)
            .fetch_optional(pool)
            .await
            .map_err(|error| format!("lecture configuration OIDC: {error}"))?;
    let runtime = if let Some(value) = stored {
        let settings: OidcSettings = serde_json::from_str(&value)
            .map_err(|error| format!("configuration OIDC enregistrée invalide: {error}"))?;
        settings
            .validated(client_secret)
            .map_err(|error| format!("configuration OIDC enregistrée: {error}"))?
            .1
    } else {
        environment_config
    };
    match runtime {
        Some(config) => Ok(Some(Arc::new(OidcService::discover(config).await?))),
        None => Ok(None),
    }
}

fn validate_oidc_config(config: &OidcConfig) -> Result<(), String> {
    validate_endpoint_url("URL de l’émetteur", &config.issuer_url)?;
    validate_endpoint_url("URL de retour", &config.redirect_url)?;
    if !config.require_verified_email && entra_tenant(&config.issuer_url).is_none() {
        return Err("L’e-mail vérifié est obligatoire pour OIDC générique ; l’exception Entra exige un tenant Microsoft précis.".into());
    }
    if let Some(end_session_url) = config.end_session_url.as_deref() {
        validate_endpoint_url("URL de déconnexion", end_session_url)?;
    }
    Ok(())
}

/// Entra's shared signing keys do not select our tenant. Never accept common,
/// organizations, consumers, or an issuer provided by the incoming token.
pub(crate) fn entra_tenant(issuer: &str) -> Option<String> {
    let url = oauth2::reqwest::Url::parse(issuer).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("login.microsoftonline.com")
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let segments: Vec<_> = url.path_segments()?.collect();
    if segments.len() != 2 || segments[1] != "v2.0" {
        return None;
    }
    Some(Uuid::parse_str(segments[0]).ok()?.to_string())
}

pub(crate) fn validate_endpoint_url(label: &str, value: &str) -> Result<(), String> {
    let url =
        oauth2::reqwest::Url::parse(value).map_err(|error| format!("{label} invalide: {error}"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err(format!(
            "{label} doit utiliser HTTPS (HTTP est réservé au développement local)"
        ));
    }
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(format!(
            "{label} ne doit contenir ni identifiants ni fragment"
        ));
    }
    Ok(())
}

fn required_text(
    field: &'static str,
    value: String,
    max_length: usize,
) -> Result<String, ApiError> {
    let value = value.trim().to_owned();
    if value.is_empty() || value.len() > max_length {
        return Err(ApiError::bad_request(
            "oidc_field_invalid",
            format!(
                "Le champ {field} est requis et doit contenir au maximum {max_length} caractères."
            ),
            Some(field),
        ));
    }
    Ok(value)
}

fn normalized_optional_text(
    field: &'static str,
    value: Option<String>,
    max_length: usize,
) -> Result<Option<String>, ApiError> {
    let value = value
        .map(|item| item.trim().to_owned())
        .filter(|item| !item.is_empty());
    if value.as_ref().is_some_and(|item| item.len() > max_length) {
        return Err(ApiError::bad_request(
            "oidc_field_invalid",
            format!("Le champ {field} doit contenir au maximum {max_length} caractères."),
            Some(field),
        ));
    }
    Ok(value)
}

fn normalized_optional_email(value: Option<String>) -> Result<Option<String>, ApiError> {
    value
        .filter(|item| !item.trim().is_empty())
        .map(|item| normalize_email(&item))
        .transpose()
}

fn normalize_domains(domains: Vec<String>) -> Result<Vec<String>, ApiError> {
    let mut normalized = domains
        .into_iter()
        .flat_map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|domain| !domain.is_empty())
                .map(str::to_ascii_lowercase)
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    normalized.sort();
    normalized.dedup();
    if normalized.len() > 100
        || normalized.iter().any(|domain| {
            domain.len() > 253
                || domain.starts_with('.')
                || domain.ends_with('.')
                || !domain.contains('.')
                || !domain
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
        })
    {
        return Err(ApiError::bad_request(
            "oidc_domain_invalid",
            "La liste contient un domaine invalide.",
            Some("allowedDomains"),
        ));
    }
    Ok(normalized)
}

pub async fn configuration(State(state): State<AppState>) -> Json<PublicOidcConfig> {
    Json(PublicOidcConfig::from_state(&state).await)
}

pub async fn admin_configuration(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<AdminOidcSettings>, ApiError> {
    let actor = authenticated_user(&auth_session).await?;
    require_admin(&actor)?;
    let stored =
        crate::postgres::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
            .bind(SETTINGS_KEY)
            .fetch_optional(&state.pool)
            .await?;
    let (settings, source) = if let Some(value) = stored {
        (
            serde_json::from_str(&value)
                .map_err(|error| ApiError::Internal(format!("stored OIDC settings: {error}")))?,
            "administration",
        )
    } else if let Some(service) = state.oidc_service().await {
        (OidcSettings::from_runtime(&service.config), "environment")
    } else {
        (OidcSettings::disabled(), "default")
    };
    Ok(Json(AdminOidcSettings {
        settings,
        client_secret_configured: state.config.oidc_client_secret.is_some(),
        source,
    }))
}

pub async fn update_admin_configuration(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(settings): Json<OidcSettings>,
) -> Result<Json<AdminOidcSettings>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    let (settings, runtime) = settings.validated(state.config.oidc_client_secret.as_deref())?;
    let service = match runtime {
        Some(config) => Some(Arc::new(OidcService::discover(config).await.map_err(
            |error| {
                ApiError::bad_request(
                    "oidc_discovery_failed",
                    format!("Le fournisseur OIDC n’a pas pu être validé : {error}"),
                    Some("issuerUrl"),
                )
            },
        )?)),
        None => None,
    };
    if settings.enabled && !settings.local_login_enabled {
        let proof = auth_session
            .session
            .get::<AuthorityProof>(ADMIN_SSO_PROOF_KEY)
            .await
            .map_err(session_error)?;
        let expected = service
            .as_ref()
            .map(|service| authority_binding(&service.config))
            .transpose()?;
        if !proof.as_ref().is_some_and(|proof| {
            proof.user_id == actor.id
                && proof.session_version == actor.session_version
                && expected
                    .as_deref()
                    .is_some_and(|expected| constant_time_value_matches(expected, &proof.binding))
        }) {
            return Err(ApiError::conflict(
                "oidc_admin_signin_required",
                "Connectez-vous d’abord en SSO avec cet administrateur, ce fournisseur et cet identifiant client avant de retirer le secours local.",
            ));
        }
    }
    let value = serde_json::to_string(&settings)
        .map_err(|error| ApiError::Internal(format!("serialize OIDC settings: {error}")))?;
    let mut cached = state.oidc.write().await;
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    ensure_admin_access_path(&mut tx, &settings).await?;
    let previous =
        crate::postgres::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
            .bind(SETTINGS_KEY)
            .fetch_optional(&mut *tx)
            .await?
            .and_then(|stored| serde_json::from_str::<OidcSettings>(&stored).ok())
            .or_else(|| {
                cached
                    .as_ref()
                    .map(|service| OidcSettings::from_runtime(&service.config))
            })
            .unwrap_or_else(OidcSettings::disabled);
    let event = settings_change(&previous, &settings).by(&actor);
    crate::postgres::query(
        "INSERT INTO settings(key, value) \
         VALUES ($1, $2) \
         ON CONFLICT(key) \
         DO UPDATE SET value = excluded.value",
    )
    .bind(SETTINGS_KEY)
    .bind(value)
    .execute(&mut *tx)
    .await?;
    if !event.is_empty() {
        event.write(&mut tx).await?;
    }
    tx.commit().await?;
    *cached = service;
    Ok(Json(AdminOidcSettings {
        settings,
        client_secret_configured: state.config.oidc_client_secret.is_some(),
        source: "administration",
    }))
}

/// Every field that changed; the client secret is the operator's and is not part of them.
fn settings_change(before: &OidcSettings, after: &OidcSettings) -> Event {
    let fields = |settings: &OidcSettings| serde_json::to_value(settings).unwrap_or_default();
    let (before, after) = (fields(before), fields(after));
    let mut event = Event::new("settings.sso_updated");
    for (key, value) in after.as_object().into_iter().flatten() {
        event = event.change(key, before[key].clone(), value.clone());
    }
    event
}

async fn ensure_admin_access_path(
    tx: &mut Transaction<'_, Postgres>,
    settings: &OidcSettings,
) -> Result<(), ApiError> {
    let accessible_admins = if settings.enabled && !settings.local_login_enabled {
        crate::postgres::query_scalar::<_, i64>(
            "SELECT COUNT(*) \
             FROM users u \
             WHERE role = 'admin' AND is_active = TRUE AND auth_provider IN ('oidc', 'both') \
             AND EXISTS (SELECT 1 FROM oidc_identities i \
             WHERE i.user_id=u.id AND i.issuer=$1)",
        )
        .bind(&settings.issuer_url)
        .fetch_one(&mut **tx)
        .await?
    } else if !settings.enabled {
        crate::postgres::query_scalar::<_, i64>(
            "SELECT COUNT(*) \
             FROM users \
             WHERE role = 'admin' AND is_active = TRUE \
             AND auth_provider IN ('local', 'both') AND password_hash <> ''",
        )
        .fetch_one(&mut **tx)
        .await?
    } else {
        return Ok(());
    };
    if accessible_admins == 0 {
        return Err(ApiError::conflict(
            "admin_access_required",
            if settings.enabled {
                "Autorisez d’abord le SSO pour au moins un administrateur actif avant de désactiver la connexion locale."
            } else {
                "Conservez au moins un administrateur actif avec un mot de passe local avant de désactiver le SSO."
            },
        ));
    }
    Ok(())
}

pub async fn start(
    State(state): State<AppState>,
    auth_session: AuthSession,
    Query(query): Query<StartQuery>,
) -> Result<Redirect, ApiError> {
    let return_to = safe_return_path(query.return_to.as_deref()).unwrap_or_else(|| "/".into());
    Ok(Redirect::to(
        &begin_flow(&state, &auth_session, return_to, None).await?,
    ))
}

async fn begin_flow(
    state: &AppState,
    auth_session: &AuthSession,
    return_to: String,
    link_account: Option<LinkAccount>,
) -> Result<String, ApiError> {
    let service = state.oidc_service().await.ok_or_else(oidc_disabled)?;
    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
    let nonce = random_token();
    let (authorization_url, csrf_state) = service
        .transport
        .client
        .authorize_url(CsrfToken::new_random)
        .add_scope(Scope::new("openid".into()))
        .add_extra_param("nonce", nonce.clone())
        .add_scope(Scope::new("email".into()))
        .add_scope(Scope::new("profile".into()))
        .set_pkce_challenge(pkce_challenge)
        .url();
    let flow = PendingFlow {
        provider_binding: service.binding()?,
        link_account,
        state: csrf_state.secret().to_owned(),
        nonce,
        pkce_verifier: pkce_verifier.secret().to_owned(),
        return_to,
        created_at: OffsetDateTime::now_utc().unix_timestamp(),
    };
    auth_session
        .session
        .insert(FLOW_SESSION_KEY, flow)
        .await
        .map_err(session_error)?;
    Ok(authorization_url.to_string())
}

pub async fn callback(
    State(state): State<AppState>,
    auth_session: AuthSession,
    Query(query): Query<CallbackQuery>,
) -> Redirect {
    let pool = state.pool.clone();
    let mut address = None;
    match callback_inner(state, auth_session, query, &mut address).await {
        Ok(redirect) => redirect,
        Err(error) => {
            let code = error.code();
            // A callback nobody started is noise anyone can produce, not a sign-in.
            if code != "oidc_flow_missing" {
                let mut event = Event::refused("signin.failed", code).detail("method", "sso");
                if let Some(email) = &address {
                    event = event.about_address(email);
                }
                refused_sign_in(event, &pool).await;
            }
            tracing::warn!(error = %error, code, "OIDC callback rejected");
            Redirect::to(&format!("/?ssoError={code}"))
        }
    }
}

async fn callback_inner(
    state: AppState,
    auth_session: AuthSession,
    query: CallbackQuery,
    address: &mut Option<String>,
) -> Result<Redirect, ApiError> {
    let service = state.oidc_service().await.ok_or_else(oidc_disabled)?;
    // The flow is consumed before any validation or network request, making callbacks single-use.
    let pending = auth_session
        .session
        .remove::<PendingFlow>(FLOW_SESSION_KEY)
        .await
        .map_err(session_error)?
        .ok_or_else(|| {
            oidc_error(
                "oidc_flow_missing",
                "Connexion SSO expirée ou déjà utilisée.",
            )
        })?;
    if !constant_time_value_matches(&pending.provider_binding, &service.binding()?) {
        return Err(oidc_error(
            "oidc_configuration_changed",
            "La configuration SSO a changé. Recommencez la connexion.",
        ));
    }
    if query.error.is_some() {
        return Err(oidc_error(
            "oidc_provider_error",
            "Le fournisseur d’identité a refusé la connexion.",
        ));
    }
    if query
        .iss
        .as_deref()
        .is_some_and(|issuer| issuer != service.issuer)
    {
        return Err(oidc_error(
            "oidc_issuer_invalid",
            "Émetteur du retour SSO invalide.",
        ));
    }
    let state_value = query
        .state
        .as_deref()
        .ok_or_else(|| oidc_error("oidc_state_invalid", "État OIDC manquant."))?;
    if !constant_time_value_matches(&pending.state, state_value) {
        return Err(oidc_error("oidc_state_invalid", "État OIDC invalide."));
    }
    if OffsetDateTime::now_utc().unix_timestamp() - pending.created_at > FLOW_MAX_AGE_SECONDS {
        return Err(oidc_error("oidc_flow_expired", "Connexion SSO expirée."));
    }
    let code = query
        .code
        .filter(|value| !value.is_empty())
        .ok_or_else(|| oidc_error("oidc_code_missing", "Code OIDC manquant."))?;
    let token_response = service
        .transport
        .client
        .exchange_code(AuthorizationCode::new(code))
        .set_pkce_verifier(PkceCodeVerifier::new(pending.pkce_verifier))
        .request_async(&service.transport)
        .await
        .map_err(|error| {
            let _ = error;
            tracing::warn!("OIDC token exchange failed");
            oidc_error(
                "oidc_exchange_failed",
                "La connexion SSO n’a pas pu être validée.",
            )
        })?;
    let id_token = token_response
        .extra_fields()
        .id_token
        .as_deref()
        .ok_or_else(|| {
            oidc_error(
                "oidc_id_token_missing",
                "Le fournisseur n’a pas retourné de jeton d’identité.",
            )
        })?;
    let claims = service
        .transport
        .verify(
            id_token,
            &pending.nonce,
            token_response.access_token().secret(),
        )
        .await
        .map_err(|_| oidc_error("oidc_token_invalid", "Le jeton d’identité est invalide."))?;
    let email = claims.email.as_deref().ok_or_else(|| {
        oidc_error(
            "oidc_email_missing",
            "Le fournisseur doit fournir l’adresse e-mail.",
        )
    })?;
    // Read in a signed token: it may name who was refused.
    *address = Some(email.to_owned());
    let email = validate_sso_email(email, claims.email_verified, &service.config)?;
    let display_name = claims
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            claims
                .preferred_username
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| email.split('@').next().unwrap_or(&email));
    if let Some(link) = &pending.link_account {
        let actor = authenticated_user(&auth_session).await?;
        if actor.id != link.id || actor.session_version != link.session_version {
            return Err(oidc_error(
                "oidc_link_session_changed",
                "Reconnectez-vous avant de lier le SSO.",
            ));
        }
    }
    let user = resolve_bound_identity(
        &state,
        VerifiedIdentity {
            issuer: &service.issuer,
            subject: &claims.sub,
            email: &email,
            display_name,
            expected_binding: Some(&pending.provider_binding),
            email_verified: claims.email_verified == Some(true),
            link_account: pending.link_account.as_ref(),
        },
    )
    .await?;
    if auth_session.user().await.is_some() {
        auth_session
            .session
            .cycle_id()
            .await
            .map_err(session_error)?;
    }
    auth_session.login(&user).await.map_err(auth_error)?;
    crate::second_factor::signed_in_with(&auth_session, "sso").await?;
    auth_session
        .session
        .insert(
            ADMIN_SSO_PROOF_KEY,
            AuthorityProof {
                user_id: user.id.clone(),
                session_version: user.session_version.clone(),
                binding: authority_binding(&service.config)?,
            },
        )
        .await
        .map_err(session_error)?;
    let _ = ensure_csrf_token(&auth_session).await?;
    Event::own("signin.succeeded", &user)
        .detail("method", "sso")
        .record(&state.pool)
        .await;
    Ok(Redirect::to(&pending.return_to))
}

struct VerifiedIdentity<'a> {
    issuer: &'a str,
    subject: &'a str,
    email: &'a str,
    display_name: &'a str,
    expected_binding: Option<&'a str>,
    email_verified: bool,
    link_account: Option<&'a LinkAccount>,
}

async fn resolve_bound_identity(
    state: &AppState,
    identity: VerifiedIdentity<'_>,
) -> Result<UserRecord, ApiError> {
    let VerifiedIdentity {
        issuer,
        subject,
        email,
        display_name,
        expected_binding,
        email_verified,
        link_account,
    } = identity;
    let service = state.oidc_service().await.ok_or_else(oidc_disabled)?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut transaction = crate::db::administration(&state.pool).await?;
    // Serialize with settings changes and verify the same provider again after the
    // network exchange. A newly configured provider must never resolve an old flow.
    if let Some(expected) = expected_binding {
        let stored =
            crate::postgres::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
                .bind(SETTINGS_KEY)
                .fetch_optional(&mut *transaction)
                .await?;
        let current = match stored {
            Some(value) => {
                serde_json::from_str::<OidcSettings>(&value)
                    .map_err(|_| ApiError::Internal("OIDC settings unavailable".into()))?
                    .validated(state.config.oidc_client_secret.as_deref())?
                    .1
            }
            None => state.config.oidc.clone(),
        };
        if !current
            .as_ref()
            .map(provider_binding)
            .transpose()?
            .as_deref()
            .is_some_and(|actual| constant_time_value_matches(expected, actual))
        {
            return Err(oidc_error(
                "oidc_configuration_changed",
                "La configuration SSO a changé. Recommencez la connexion.",
            ));
        }
    }
    // A password reset or revocation during the IdP round trip also cancels a link.
    if let Some(account) = link_account {
        let current = find_user_by_id_in(&mut transaction, &account.id)
            .await?
            .ok_or_else(ApiError::unauthorized)?;
        if !current.is_active
            || current.session_version != account.session_version
            || !matches!(current.auth_provider.as_str(), "local" | "both")
            || !current.email.eq_ignore_ascii_case(email)
        {
            return Err(oidc_error(
                "oidc_link_account_mismatch",
                "Le compte SSO doit correspondre au compte local confirmé.",
            ));
        }
    }
    if let Some(user_id) = crate::postgres::query_scalar::<_, String>(
        "SELECT user_id FROM oidc_identities WHERE issuer = $1 AND subject = $2",
    )
    .bind(issuer)
    .bind(subject)
    .fetch_optional(&mut *transaction)
    .await?
    {
        if link_account.is_some_and(|account| account.id != user_id) {
            return Err(oidc_error(
                "oidc_identity_conflict",
                "Cette identité SSO est déjà liée à un autre compte.",
            ));
        }
        let mut user = find_user_by_id_in(&mut transaction, &user_id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        if !user.is_active || !matches!(user.auth_provider.as_str(), "oidc" | "both") {
            return Err(oidc_error(
                "oidc_account_inactive",
                "Ce compte n’est pas autorisé à utiliser le SSO.",
            ));
        }
        crate::postgres::query(
            "UPDATE oidc_identities SET last_login_at = $1 WHERE issuer = $2 AND subject = $3",
        )
        .bind(now)
        .bind(issuer)
        .bind(subject)
        .execute(&mut *transaction)
        .await?;
        crate::postgres::query(
            "UPDATE users SET last_login_at = $1, updated_at = $2 WHERE id = $3",
        )
        .bind(now)
        .bind(now)
        .bind(&user_id)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        user.last_login_at = Some(now);
        return Ok(user);
    }

    if let Some(account) = link_account {
        insert_identity(&mut transaction, issuer, subject, &account.id, now).await?;
        crate::postgres::query(
            "UPDATE users \
             SET auth_provider='both', session_version=$1, last_login_at=$2, updated_at=$2 \
             WHERE id=$3",
        )
        .bind(random_token())
        .bind(now)
        .bind(&account.id)
        .execute(&mut *transaction)
        .await?;
        if let Some(user) = find_user_by_id_in(&mut transaction, &account.id).await? {
            Event::own("account.sso_linked", &user)
                .write(&mut transaction)
                .await?;
        }
        transaction.commit().await?;
        return find_user_by_id(&state.pool, &account.id)
            .await?
            .ok_or_else(ApiError::not_found);
    }

    if let Some(user) = find_user_by_email_in(&mut transaction, email).await? {
        if !email_verified {
            return Err(oidc_error(
                "oidc_explicit_link_required",
                "Confirmez le compte local avant de le lier à cette identité SSO.",
            ));
        }
        if !user.is_active {
            return Err(oidc_error(
                "oidc_account_inactive",
                "Ce compte est désactivé.",
            ));
        }
        if !matches!(user.auth_provider.as_str(), "oidc" | "both") {
            return Err(oidc_error(
                "oidc_link_required",
                "Un administrateur doit autoriser le SSO pour ce compte existant.",
            ));
        }
        insert_identity(&mut transaction, issuer, subject, &user.id, now).await?;
        crate::postgres::query(
            "UPDATE users SET last_login_at = $1, updated_at = $2 WHERE id = $3",
        )
        .bind(now)
        .bind(now)
        .bind(&user.id)
        .execute(&mut *transaction)
        .await?;
        Event::own("account.sso_linked", &user)
            .write(&mut transaction)
            .await?;
        transaction.commit().await?;
        return find_user_by_id(&state.pool, &user.id)
            .await?
            .ok_or_else(ApiError::not_found);
    }

    let active_admin_count = crate::postgres::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = TRUE",
    )
    .fetch_one(&mut *transaction)
    .await?;
    let bootstrap_admin = email_verified
        && active_admin_count == 0
        && service
            .config
            .bootstrap_admin_email
            .as_deref()
            .is_some_and(|allowed| allowed.eq_ignore_ascii_case(email));
    if active_admin_count == 0 && service.config.bootstrap_admin_email.is_some() && !bootstrap_admin
    {
        return Err(oidc_error(
            "oidc_bootstrap_admin_required",
            "Le compte administrateur SSO initial doit se connecter en premier.",
        ));
    }
    if !service.config.jit_provisioning && !bootstrap_admin {
        return Err(oidc_error(
            "oidc_account_not_provisioned",
            "Aucun compte Scalengi n’est autorisé pour cette identité.",
        ));
    }
    let id = Uuid::new_v4().to_string();
    let role = if bootstrap_admin { "admin" } else { "member" };
    let session_version = random_token();
    crate::postgres::query(
        "INSERT INTO users(id, email, display_name, password_hash, auth_provider, \
         session_version, role, is_active, failed_login_attempts, created_at, \
         updated_at, last_login_at) \
         VALUES ($1, $2, $3, '', 'oidc', $4, $5, TRUE, 0, $6, $7, $8)",
    )
    .bind(&id)
    .bind(email)
    .bind(display_name)
    .bind(session_version)
    .bind(role)
    .bind(now)
    .bind(now)
    .bind(now)
    .execute(&mut *transaction)
    .await?;
    insert_identity(&mut transaction, issuer, subject, &id, now).await?;
    if bootstrap_admin {
        crate::postgres::query(
            "UPDATE settings SET value = 'true' WHERE key = 'bootstrap_claimed'",
        )
        .execute(&mut *transaction)
        .await?;
    }
    if let Some(user) = find_user_by_id_in(&mut transaction, &id).await? {
        Event::own("account.created", &user)
            .detail("role", role)
            .detail("source", "sso")
            .write(&mut transaction)
            .await?;
    }
    transaction.commit().await?;
    find_user_by_id(&state.pool, &id)
        .await?
        .ok_or_else(ApiError::not_found)
}

#[cfg(test)]
async fn resolve_identity(
    state: &AppState,
    issuer: &str,
    subject: &str,
    email: &str,
    name: &str,
) -> Result<UserRecord, ApiError> {
    resolve_bound_identity(
        state,
        VerifiedIdentity {
            issuer,
            subject,
            email,
            display_name: name,
            expected_binding: None,
            email_verified: true,
            link_account: None,
        },
    )
    .await
}

async fn find_user_by_email_in(
    transaction: &mut Transaction<'_, Postgres>,
    email: &str,
) -> Result<Option<UserRecord>, ApiError> {
    Ok(
        crate::postgres::query_as::<_, UserRecord>(crate::models::USER_SELECT_BY_EMAIL)
            .bind(email)
            .fetch_optional(&mut **transaction)
            .await?,
    )
}

async fn find_user_by_id_in(
    transaction: &mut Transaction<'_, Postgres>,
    id: &str,
) -> Result<Option<UserRecord>, ApiError> {
    Ok(
        crate::postgres::query_as::<_, UserRecord>(crate::models::USER_SELECT_BY_ID)
            .bind(id)
            .fetch_optional(&mut **transaction)
            .await?,
    )
}

async fn insert_identity(
    transaction: &mut Transaction<'_, Postgres>,
    issuer: &str,
    subject: &str,
    user_id: &str,
    now: i64,
) -> Result<(), ApiError> {
    crate::postgres::query("INSERT INTO oidc_identities(issuer, subject, user_id, created_at, \
                            last_login_at) \
                            VALUES ($1, $2, $3, $4, $5)")
        .bind(issuer).bind(subject).bind(user_id).bind(now).bind(now)
        .execute(&mut **transaction).await.map_err(|error| {
            if matches!(&error, crate::postgres::Error::Database(database) if database.is_unique_violation()) {
                oidc_error("oidc_identity_conflict", "Cette identité SSO est déjà liée à un autre compte.")
            } else {
                error.into()
            }
        })?;
    Ok(())
}

fn validate_sso_email(
    email: &str,
    email_verified: Option<bool>,
    config: &OidcConfig,
) -> Result<String, ApiError> {
    let email = normalize_email(email)?;
    let pinned_entra = entra_tenant(&config.issuer_url).is_some();
    if email_verified != Some(true)
        && (config.require_verified_email || !pinned_entra || email_verified == Some(false))
    {
        return Err(oidc_error(
            "oidc_email_unverified",
            "Le fournisseur n’a pas confirmé cette adresse e-mail.",
        ));
    }
    let domain = email
        .rsplit_once('@')
        .map(|(_, domain)| domain)
        .unwrap_or_default();
    if !config.allow_any_domain
        && !config
            .allowed_domains
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(domain))
    {
        return Err(oidc_error(
            "oidc_domain_forbidden",
            "Le domaine de cette adresse e-mail n’est pas autorisé.",
        ));
    }
    Ok(email)
}

fn safe_return_path(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    (value.starts_with('/')
        && !value.starts_with("//")
        && !value.contains('\\')
        && value.len() <= 2048
        && !value.chars().any(char::is_control))
    .then(|| value.to_owned())
}

fn oidc_disabled() -> ApiError {
    ApiError::Client {
        status: StatusCode::NOT_FOUND,
        code: "oidc_disabled",
        message: "Le SSO n’est pas configuré.".into(),
        field: None,
    }
}

fn oidc_error(code: &'static str, message: &'static str) -> ApiError {
    ApiError::Client {
        status: StatusCode::FORBIDDEN,
        code,
        message: message.into(),
        field: None,
    }
}

fn session_error(error: tower_sessions::session::Error) -> ApiError {
    ApiError::Internal(format!("session: {error}"))
}

fn auth_error(error: axum_login::Error<AuthBackend>) -> ApiError {
    ApiError::Internal(format!("authentication session: {error}"))
}

#[cfg(test)]
#[path = "oidc_tests.rs"]
mod tests;
