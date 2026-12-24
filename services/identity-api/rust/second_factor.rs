//! Second factor of accounts with a password (ADR 0063): a time-based one-time code of six
//! digits (RFC 6238, SHA-1, 30 seconds, what every authenticator application reads) and ten
//! single-use recovery codes. The secret is encrypted with a key kept outside the database;
//! a recovery code is random enough for its SHA-256 to be safe at rest. Single sign-on keeps
//! the second factor of its provider and never asks for one here.
use std::sync::Arc;

use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, NONCE_LEN, Nonce, RandomizedNonceKey},
    hmac,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::OffsetDateTime;

use crate::{
    auth::{
        authenticate_mutation, authenticated_user, require_admin, require_allowed_origin,
        require_current_password,
    },
    error::ApiError,
    journal::Event,
    models::UserRecord,
    postgres::{self, PgConnection, PgPool},
    security::{constant_time_value_matches, random_token},
    session::AuthSession,
    state::AppState,
};

const STEP_SECONDS: i64 = 30;
const SECRET_BYTES: usize = 20;
const RECOVERY_CODES: usize = 10;
/// 80 random bits: 16 characters.
const RECOVERY_BYTES: usize = 10;
/// A secret shown on screen is confirmed within a quarter of an hour.
const PENDING_SECONDS: i64 = 15 * 60;
/// Every fifth refused code in a row locks codes for a quarter of an hour, then twice as
/// long each time, up to a day. Recovery codes still work: they cannot be guessed.
const FAILURES_PER_LOCK: i64 = 5;
const LOCK_MINUTES: i64 = 15;
const MAX_LOCK_MINUTES: i64 = 24 * 60;
const SETTING: &str = "second_factor_required";
const SIGN_IN_METHOD: &str = "sign_in_method";

/// The key of `SCALENGI_AUTH_ENCRYPTION_KEY`.
#[derive(Clone)]
pub struct Key(Arc<RandomizedNonceKey>);

impl Key {
    /// 32 bytes as 64 hexadecimal characters.
    pub fn parse(value: &str) -> Option<Self> {
        let value = value.trim();
        if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let bytes = (0..64)
            .step_by(2)
            .map(|index| u8::from_str_radix(value.get(index..index + 2)?, 16).ok())
            .collect::<Option<Vec<u8>>>()?;
        RandomizedNonceKey::new(&AES_256_GCM, &bytes)
            .ok()
            .map(|key| Self(Arc::new(key)))
    }

    /// `nonce || ciphertext || tag`, which opens for this account only.
    fn seal(&self, user: &str, secret: &[u8]) -> Result<Vec<u8>, ApiError> {
        let mut sealed = secret.to_vec();
        let nonce = self
            .0
            .seal_in_place_append_tag(Aad::from(user.as_bytes()), &mut sealed)
            .map_err(|_| ApiError::Internal("second factor encryption".into()))?;
        Ok([nonce.as_ref().as_slice(), &sealed].concat())
    }

    fn open(&self, user: &str, stored: &[u8]) -> Option<Vec<u8>> {
        let (nonce, sealed) = stored.split_at_checked(NONCE_LEN)?;
        let mut sealed = sealed.to_vec();
        let secret = self
            .0
            .open_in_place(
                Nonce::try_assume_unique_for_key(nonce).ok()?,
                Aad::from(user.as_bytes()),
                &mut sealed,
            )
            .ok()?;
        Some(secret.to_vec())
    }
}

fn random<const N: usize>() -> Result<[u8; N], ApiError> {
    let mut bytes = [0; N];
    aws_lc_rs::rand::fill(&mut bytes)
        .map_err(|_| ApiError::Internal("random source unavailable".into()))?;
    Ok(bytes)
}

/// RFC 4648 base 32, without padding.
fn base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut text = String::new();
    let (mut bits, mut count) = (0u32, 0);
    for byte in bytes {
        bits = (bits << 8) | u32::from(*byte);
        count += 8;
        while count >= 5 {
            count -= 5;
            text.push(char::from(ALPHABET[((bits >> count) & 31) as usize]));
        }
        bits &= (1 << count) - 1;
    }
    if count > 0 {
        text.push(char::from(ALPHABET[((bits << (5 - count)) & 31) as usize]));
    }
    text
}

/// Groups of four, easier to read and to copy by hand.
fn grouped(text: &str, separator: &str) -> String {
    let characters: Vec<char> = text.chars().collect();
    characters
        .chunks(4)
        .map(|group| group.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join(separator)
}

/// The six digits of one time step (RFC 4226, section 5.3).
fn code_at(secret: &[u8], step: i64) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret);
    let tag = hmac::sign(&key, &step.to_be_bytes());
    let bytes = tag.as_ref();
    let offset = bytes.last().map_or(0, |last| usize::from(last & 15));
    let number = bytes
        .iter()
        .skip(offset)
        .take(4)
        .fold(0u32, |number, byte| (number << 8) | u32::from(*byte))
        & 0x7fff_ffff;
    format!("{:06}", number % 1_000_000)
}

/// The step a code belongs to: the current one, or its neighbour for a clock that drifts,
/// and never one already used.
fn matching_step(secret: &[u8], code: &str, now: i64, last_step: i64) -> Option<i64> {
    let current = now / STEP_SECONDS;
    (current - 1..=current + 1)
        .filter(|step| *step > last_step)
        .find(|step| constant_time_value_matches(&code_at(secret, *step), code))
}

/// How long the `failures`th refused code in a row locks codes, in minutes.
fn lock_minutes(failures: i64) -> Option<i64> {
    if failures < FAILURES_PER_LOCK || failures % FAILURES_PER_LOCK != 0 {
        return None;
    }
    let doublings = (failures / FAILURES_PER_LOCK - 1).min(10);
    Some((LOCK_MINUTES << doublings).min(MAX_LOCK_MINUTES))
}

/// What a person typed, without the spaces and dashes the screens show.
fn typed(code: &str) -> String {
    code.chars()
        .filter(|character| !character.is_whitespace() && *character != '-')
        .take(64)
        .collect::<String>()
        .to_ascii_uppercase()
}

fn hash(code: &str) -> Vec<u8> {
    Sha256::digest(code.as_bytes()).to_vec()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Check {
    Accepted,
    /// One of the recovery codes, which no longer works.
    Recovered {
        left: i64,
    },
    Refused {
        /// Set when this refusal locked codes, for that many minutes.
        locked_minutes: Option<i64>,
    },
    Locked,
    /// The key is missing or is not the one that sealed the secret.
    Unavailable,
}

/// Whether the account has a confirmed second factor.
pub async fn enabled(connection: &mut PgConnection, user: &str) -> Result<bool, ApiError> {
    Ok(postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM second_factors WHERE user_id = $1 AND secret IS NOT NULL)",
    )
    .bind(user)
    .fetch_one(connection)
    .await?)
}

/// Checks a code of an account whose second factor is on, and records the use or the
/// refusal in the caller's transaction, which must commit in both cases.
pub async fn check(
    tx: &mut PgConnection,
    key: Option<&Key>,
    user: &str,
    code: &str,
    now: i64,
) -> Result<Check, ApiError> {
    let (secret, last_step, failures, locked_until): (Vec<u8>, i64, i64, Option<i64>) =
        postgres::query_as(
            "SELECT secret, last_step, failed_attempts, locked_until FROM second_factors \
             WHERE user_id = $1 AND secret IS NOT NULL FOR UPDATE",
        )
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    let code = typed(code);
    let is_time_code = code.len() == 6 && code.bytes().all(|byte| byte.is_ascii_digit());
    if is_time_code {
        if locked_until.is_some_and(|until| until > now) {
            return Ok(Check::Locked);
        }
        let Some(secret) = key.and_then(|key| key.open(user, &secret)) else {
            tracing::error!("second factor secret unreadable: check SCALENGI_AUTH_ENCRYPTION_KEY");
            return Ok(Check::Unavailable);
        };
        if let Some(step) = matching_step(&secret, &code, now, last_step) {
            postgres::query(
                "UPDATE second_factors SET last_step = $2, failed_attempts = 0, \
                 locked_until = NULL WHERE user_id = $1",
            )
            .bind(user)
            .bind(step)
            .execute(&mut *tx)
            .await?;
            return Ok(Check::Accepted);
        }
    } else {
        let used = postgres::query(
            "UPDATE recovery_codes SET used_at = $3 \
             WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL",
        )
        .bind(user)
        .bind(hash(&code))
        .bind(now)
        .execute(&mut *tx)
        .await?;
        if used.rows_affected() == 1 {
            postgres::query(
                "UPDATE second_factors SET failed_attempts = 0, locked_until = NULL \
                 WHERE user_id = $1",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            return Ok(Check::Recovered {
                left: recovery_codes_left(tx, user).await?,
            });
        }
    }
    let locked_minutes = lock_minutes(failures + 1);
    postgres::query(
        "UPDATE second_factors SET failed_attempts = failed_attempts + 1, \
         locked_until = COALESCE($2, locked_until) WHERE user_id = $1",
    )
    .bind(user)
    .bind(locked_minutes.map(|minutes| now + minutes * 60))
    .execute(&mut *tx)
    .await?;
    Ok(Check::Refused { locked_minutes })
}

/// The event of a refused code and, when it locked codes, the one that says so.
pub async fn record_refusal(pool: &PgPool, event: Event, user: &UserRecord, check: &Check) {
    crate::journal::refused_sign_in(event.about(user), pool).await;
    if let Check::Refused {
        locked_minutes: Some(minutes),
    } = check
    {
        Event::refused("account.locked", "too_many_wrong_codes")
            .about(user)
            .detail("minutes", *minutes)
            .record(pool)
            .await;
    }
}

pub fn refusal_reason(check: &Check) -> &'static str {
    match check {
        Check::Locked => "codes_locked",
        Check::Unavailable => "codes_unavailable",
        _ => "wrong_code",
    }
}

pub fn refusal_error(check: &Check, status: StatusCode) -> ApiError {
    match check {
        Check::Unavailable => unavailable(),
        Check::Locked => ApiError::Client {
            status,
            code: "second_factor_locked",
            message:
                "Trop de codes refusés. Réessayez plus tard ou utilisez un code de récupération."
                    .into(),
            field: Some("code"),
        },
        _ => ApiError::Client {
            status,
            code: "second_factor_invalid",
            message: "Code incorrect.".into(),
            field: Some("code"),
        },
    }
}

fn unavailable() -> ApiError {
    ApiError::conflict(
        "second_factor_unavailable",
        "Le serveur n’a pas la clé de chiffrement du second facteur.",
    )
}

async fn recovery_codes_left(
    connection: &mut PgConnection,
    user: &str,
) -> Result<i64, postgres::Error> {
    postgres::query_scalar(
        "SELECT count(*) FROM recovery_codes WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(user)
    .fetch_one(connection)
    .await
}

/// Replaces the recovery codes and returns the new ones, as they are shown once.
async fn renew_recovery_codes(tx: &mut PgConnection, user: &str) -> Result<Vec<String>, ApiError> {
    postgres::query("DELETE FROM recovery_codes WHERE user_id = $1")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let mut codes = Vec::with_capacity(RECOVERY_CODES);
    for _ in 0..RECOVERY_CODES {
        let code = base32(&random::<RECOVERY_BYTES>()?);
        postgres::query("INSERT INTO recovery_codes(user_id, code_hash) VALUES ($1, $2)")
            .bind(user)
            .bind(hash(&code))
            .execute(&mut *tx)
            .await?;
        codes.push(grouped(&code, "-"));
    }
    Ok(codes)
}

/// Who must have a second factor.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Requirement {
    Off,
    Admins,
    Everyone,
}

impl Requirement {
    fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Admins => "admins",
            Self::Everyone => "everyone",
        }
    }

    async fn read(connection: &mut PgConnection) -> Result<Self, ApiError> {
        let value: Option<String> =
            postgres::query_scalar("SELECT value FROM settings WHERE key = $1")
                .bind(SETTING)
                .fetch_optional(connection)
                .await?;
        Ok(match value.as_deref() {
            Some("admins") => Self::Admins,
            Some("everyone") => Self::Everyone,
            _ => Self::Off,
        })
    }

    fn concerns(self, user: &UserRecord) -> bool {
        has_password(user)
            && match self {
                Self::Off => false,
                Self::Admins => user.role == "admin",
                Self::Everyone => true,
            }
    }
}

fn has_password(user: &UserRecord) -> bool {
    matches!(user.auth_provider.as_str(), "local" | "both") && !user.password_hash.is_empty()
}

fn session_error(error: tower_sessions::session::Error) -> ApiError {
    ApiError::Internal(format!("session: {error}"))
}

/// Remembers how this session signed in: single sign-on answers to its provider's factor.
pub async fn signed_in_with(
    auth_session: &AuthSession,
    method: &'static str,
) -> Result<(), ApiError> {
    auth_session
        .session
        .insert(SIGN_IN_METHOD, method)
        .await
        .map_err(session_error)
}

/// Says at start that a requirement cannot be applied, since nobody can enrol without the key.
pub async fn check_key(state: &AppState) -> Result<(), ApiError> {
    if state.config.encryption_key.is_none()
        && !matches!(
            Requirement::read(&mut *state.pool.acquire().await?).await?,
            Requirement::Off
        )
    {
        tracing::warn!(
            "a second factor is required but SCALENGI_AUTH_ENCRYPTION_KEY is missing: nobody is asked to set one up"
        );
    }
    Ok(())
}

/// Whether this session must set up a second factor before anything else. Without the
/// encryption key nobody can: asking for it would lock every account out.
pub async fn must_enrol(
    state: &AppState,
    auth_session: &AuthSession,
    user: &UserRecord,
) -> Result<bool, ApiError> {
    if state.config.encryption_key.is_none() {
        return Ok(false);
    }
    let mut connection = state.pool.acquire().await?;
    if !Requirement::read(&mut connection).await?.concerns(user)
        || enabled(&mut connection, &user.id).await?
    {
        return Ok(false);
    }
    let method: Option<String> = auth_session
        .session
        .get(SIGN_IN_METHOD)
        .await
        .map_err(session_error)?;
    Ok(method.as_deref() != Some("sso"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The server has the key that encrypts secrets.
    available: bool,
    /// The account signs in with a password.
    applicable: bool,
    enabled: bool,
    enabled_at: Option<String>,
    recovery_codes_left: i64,
    /// The instance requires it of this account: it cannot be turned off.
    required: bool,
}

async fn read_status(
    connection: &mut PgConnection,
    available: bool,
    user: &UserRecord,
) -> Result<Status, ApiError> {
    let enabled_at: Option<String> = postgres::query_scalar(
        "SELECT to_char(to_timestamp(enabled_at) AT TIME ZONE 'UTC', \
         'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM second_factors \
         WHERE user_id = $1 AND secret IS NOT NULL",
    )
    .bind(&user.id)
    .fetch_optional(&mut *connection)
    .await?;
    Ok(Status {
        available,
        applicable: has_password(user),
        enabled: enabled_at.is_some(),
        enabled_at,
        recovery_codes_left: recovery_codes_left(connection, &user.id).await?,
        required: Requirement::read(connection).await?.concerns(user),
    })
}

pub async fn status(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<Status>, ApiError> {
    let user = authenticated_user(&auth_session).await?;
    let mut connection = state.pool.acquire().await?;
    let available = state.config.encryption_key.is_some();
    Ok(Json(read_status(&mut connection, available, &user).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirmation {
    current_password: String,
    /// Asked for once the second factor is on: a current code or a recovery code.
    code: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodeInput {
    code: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Enrolment {
    /// For typing by hand, in groups of four.
    secret: String,
    uri: String,
    qr: QrCode,
}

#[derive(Serialize)]
pub struct QrCode {
    /// Modules on a side, without the margin.
    size: i32,
    /// The dark modules as an SVG path, one unit per module.
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryCodes {
    recovery_codes: Vec<String>,
}

/// The same person as at sign-in: the password and, once the second factor is on, a code.
async fn confirm_person(
    state: &AppState,
    auth_session: &AuthSession,
    user: &UserRecord,
    input: Confirmation,
) -> Result<(), ApiError> {
    if !has_password(user) {
        return Err(ApiError::conflict(
            "second_factor_not_applicable",
            "Ce compte est géré par le fournisseur SSO.",
        ));
    }
    require_current_password(
        state,
        auth_session,
        user,
        input.current_password,
        "second_factor.refused",
    )
    .await?;
    let mut tx = state.pool.begin().await?;
    if !enabled(&mut tx, &user.id).await? {
        return Ok(());
    }
    let Some(code) = input.code.filter(|code| !code.trim().is_empty()) else {
        return Err(ApiError::bad_request(
            "second_factor_required",
            "Saisissez un code de votre application ou un code de récupération.",
            Some("code"),
        ));
    };
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let key = state.config.encryption_key.as_ref();
    let checked = check(&mut tx, key, &user.id, &code, now).await?;
    if let Check::Recovered { left } = checked {
        recovery_used(user, left).write(&mut tx).await?;
    }
    tx.commit().await?;
    match checked {
        Check::Accepted | Check::Recovered { .. } => Ok(()),
        refused => {
            let event = Event::refused("second_factor.refused", refusal_reason(&refused)).by(user);
            record_refusal(&state.pool, event, user, &refused).await;
            Err(refusal_error(&refused, StatusCode::BAD_REQUEST))
        }
    }
}

pub fn recovery_used(user: &UserRecord, left: i64) -> Event {
    Event::own("second_factor.recovery_used", user).detail("left", left)
}

/// The name an authenticator application shows: the instance's address tells two apart.
fn issuer(origins: &[String]) -> String {
    let host = origins
        .first()
        .and_then(|origin| oauth2::reqwest::Url::parse(origin).ok())
        .and_then(|url| url.host_str().map(str::to_owned));
    match host.as_deref() {
        None | Some("localhost" | "127.0.0.1" | "[::1]") => "Scalengi".into(),
        // A colon separates the issuer from the account: an IPv6 address has some.
        Some(host) => format!("Scalengi {}", host.replace(':', ".")),
    }
}

fn enrolment_uri(issuer: &str, email: &str, secret: &str) -> Result<String, ApiError> {
    let mut uri = oauth2::reqwest::Url::parse("otpauth://totp/")
        .map_err(|_| ApiError::Internal("enrolment address".into()))?;
    uri.set_path(&format!("/{issuer}:{email}"));
    uri.query_pairs_mut()
        .append_pair("secret", secret)
        .append_pair("issuer", issuer)
        .append_pair("algorithm", "SHA1")
        .append_pair("digits", "6")
        .append_pair("period", "30");
    // Some applications read `+` as itself in the issuer, others as a space in the address:
    // neither is left to guess.
    let (account, query) = (uri.path(), uri.query().unwrap_or_default());
    Ok(format!(
        "otpauth://totp{}?{}",
        account.replace('+', "%2B"),
        query.replace('+', "%20")
    ))
}

fn qr_code(text: &str) -> Result<QrCode, ApiError> {
    let code = qrcodegen::QrCode::encode_text(text, qrcodegen::QrCodeEcc::Medium)
        .map_err(|_| ApiError::Internal("QR code too long".into()))?;
    let size = code.size();
    let path = (0..size)
        .flat_map(|y| (0..size).map(move |x| (x, y)))
        .filter(|(x, y)| code.get_module(*x, *y))
        .map(|(x, y)| format!("M{x} {y}h1v1h-1z"))
        .collect();
    Ok(QrCode { size, path })
}

/// Shows a new secret. Nothing changes at sign-in until a first code confirms it; the
/// secret of the former device keeps working until then.
pub async fn start(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<Confirmation>,
) -> Result<Json<Enrolment>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    let key = state
        .config
        .encryption_key
        .as_ref()
        .ok_or_else(unavailable)?;
    confirm_person(&state, &auth_session, &user, body).await?;
    let secret = random::<SECRET_BYTES>()?;
    postgres::query(
        "INSERT INTO second_factors(user_id, pending_secret, pending_since) VALUES ($1, $2, $3) \
         ON CONFLICT (user_id) DO UPDATE \
         SET pending_secret = EXCLUDED.pending_secret, pending_since = EXCLUDED.pending_since",
    )
    .bind(&user.id)
    .bind(key.seal(&user.id, &secret)?)
    .bind(OffsetDateTime::now_utc().unix_timestamp())
    .execute(&state.pool)
    .await?;
    let secret = base32(&secret);
    let uri = enrolment_uri(&issuer(&state.config.allowed_origins), &user.email, &secret)?;
    Ok(Json(Enrolment {
        qr: qr_code(&uri)?,
        secret: grouped(&secret, " "),
        uri,
    }))
}

/// Turns the second factor on with a first code, and gives the recovery codes.
pub async fn confirm(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<CodeInput>,
) -> Result<Json<RecoveryCodes>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    let key = state
        .config
        .encryption_key
        .as_ref()
        .ok_or_else(unavailable)?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut tx = state.pool.begin().await?;
    let pending: Option<(Vec<u8>, bool)> = postgres::query_as(
        "SELECT pending_secret, secret IS NOT NULL FROM second_factors \
         WHERE user_id = $1 AND pending_since > $2 FOR UPDATE",
    )
    .bind(&user.id)
    .bind(now - PENDING_SECONDS)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((sealed, replaced)) = pending.filter(|_| has_password(&user)) else {
        return Err(ApiError::conflict(
            "second_factor_expired",
            "Recommencez l’activation : le code affiché n’est plus valable.",
        ));
    };
    let secret = key.open(&user.id, &sealed).ok_or_else(unavailable)?;
    let Some(step) = matching_step(&secret, &typed(&body.code), now, 0) else {
        drop(tx);
        Event::refused("second_factor.refused", "wrong_code")
            .by(&user)
            .about(&user)
            .record(&state.pool)
            .await;
        return Err(ApiError::bad_request(
            "second_factor_invalid",
            "Code incorrect.",
            Some("code"),
        ));
    };
    postgres::query(
        "UPDATE second_factors SET secret = pending_secret, enabled_at = $2, \
         pending_secret = NULL, pending_since = NULL, last_step = $3, failed_attempts = 0, \
         locked_until = NULL WHERE user_id = $1",
    )
    .bind(&user.id)
    .bind(now)
    .bind(step)
    .execute(&mut *tx)
    .await?;
    let recovery_codes = renew_recovery_codes(&mut tx, &user.id).await?;
    Event::own("second_factor.enabled", &user)
        .detail("deviceReplaced", replaced)
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    Ok(Json(RecoveryCodes { recovery_codes }))
}

/// New recovery codes; the former ones stop working.
pub async fn renew(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<Confirmation>,
) -> Result<Json<RecoveryCodes>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    confirm_person(&state, &auth_session, &user, body).await?;
    let mut tx = state.pool.begin().await?;
    if !enabled(&mut tx, &user.id).await? {
        return Err(not_enabled());
    }
    let recovery_codes = renew_recovery_codes(&mut tx, &user.id).await?;
    Event::own("second_factor.recovery_renewed", &user)
        .write(&mut tx)
        .await?;
    tx.commit().await?;
    Ok(Json(RecoveryCodes { recovery_codes }))
}

fn not_enabled() -> ApiError {
    ApiError::conflict("second_factor_off", "Le second facteur n’est pas activé.")
}

pub async fn disable(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<Confirmation>,
) -> Result<Json<Status>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let user = authenticate_mutation(&auth_session, &headers).await?;
    let mandatory = || {
        ApiError::conflict(
            "second_factor_mandatory",
            "Votre administrateur exige un second facteur.",
        )
    };
    // Said before the password and a code are spent; decided again in the transaction.
    if Requirement::read(&mut *state.pool.acquire().await?)
        .await?
        .concerns(&user)
    {
        return Err(mandatory());
    }
    confirm_person(&state, &auth_session, &user, body).await?;
    let mut tx = state.pool.begin().await?;
    if Requirement::read(&mut tx).await?.concerns(&user) {
        return Err(mandatory());
    }
    if !remove(&mut tx, &user.id).await? {
        return Err(not_enabled());
    }
    Event::own("second_factor.disabled", &user)
        .write(&mut tx)
        .await?;
    let available = state.config.encryption_key.is_some();
    let status = read_status(&mut tx, available, &user).await?;
    tx.commit().await?;
    Ok(Json(status))
}

/// Forgets the second factor of an account; whether it was on.
pub async fn remove(tx: &mut PgConnection, user: &str) -> Result<bool, ApiError> {
    Ok(postgres::query_scalar::<_, bool>(
        "DELETE FROM second_factors WHERE user_id = $1 RETURNING secret IS NOT NULL",
    )
    .bind(user)
    .fetch_optional(tx)
    .await?
    .unwrap_or(false))
}

async fn subject(connection: &mut PgConnection, id: &str) -> Result<UserRecord, ApiError> {
    crate::backend::find_user_in(connection, id)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// The second factor of an account, for an instance administrator.
pub async fn account_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
    auth_session: AuthSession,
) -> Result<Json<Status>, ApiError> {
    require_admin(&authenticated_user(&auth_session).await?)?;
    let mut connection = state.pool.acquire().await?;
    let user = subject(&mut connection, &id).await?;
    let available = state.config.encryption_key.is_some();
    Ok(Json(read_status(&mut connection, available, &user).await?))
}

/// An instance administrator forgets the second factor of someone who lost their device.
/// Every session of the account ends: the lost device may hold one.
pub async fn reset(
    State(state): State<AppState>,
    Path(id): Path<String>,
    auth_session: AuthSession,
    headers: HeaderMap,
) -> Result<Json<Status>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    if actor.id == id {
        return Err(ApiError::forbidden(
            "Gérez votre propre second facteur depuis Mon compte.",
        ));
    }
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let user = subject(&mut tx, &id).await?;
    if !remove(&mut tx, &id).await? {
        return Err(not_enabled());
    }
    postgres::query("UPDATE users SET session_version = $2, updated_at = $3 WHERE id = $1")
        .bind(&id)
        .bind(random_token())
        .bind(OffsetDateTime::now_utc().unix_timestamp())
        .execute(&mut *tx)
        .await?;
    Event::new("second_factor.reset")
        .by(&actor)
        .about(&user)
        .write(&mut tx)
        .await?;
    let available = state.config.encryption_key.is_some();
    let status = read_status(&mut tx, available, &user).await?;
    tx.commit().await?;
    Ok(Json(status))
}

#[derive(Serialize)]
pub struct Setting {
    required: Requirement,
    available: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingInput {
    required: Requirement,
}

pub async fn setting(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<Setting>, ApiError> {
    require_admin(&authenticated_user(&auth_session).await?)?;
    let mut connection = state.pool.acquire().await?;
    Ok(Json(Setting {
        required: Requirement::read(&mut connection).await?,
        available: state.config.encryption_key.is_some(),
    }))
}

pub async fn save_setting(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<SettingInput>,
) -> Result<Json<Setting>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    let available = state.config.encryption_key.is_some();
    if body.required != Requirement::Off && !available {
        return Err(unavailable());
    }
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    // Whoever requires it has tried it: a wrong server clock shows here, not to everyone.
    if body.required.concerns(&actor) && !enabled(&mut tx, &actor.id).await? {
        return Err(ApiError::conflict(
            "second_factor_own_first",
            "Activez d’abord votre propre second facteur dans Mon compte.",
        ));
    }
    let before = Requirement::read(&mut tx).await?;
    postgres::query(
        "INSERT INTO settings(key, value) VALUES ($1, $2) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind(SETTING)
    .bind(body.required.as_str())
    .execute(&mut *tx)
    .await?;
    let event = Event::new("settings.second_factor_updated")
        .by(&actor)
        .change("required", before.as_str(), body.required.as_str());
    if !event.is_empty() {
        event.write(&mut tx).await?;
    }
    tx.commit().await?;
    Ok(Json(Setting {
        required: body.required,
        available,
    }))
}

#[cfg(test)]
pub const TEST_KEY: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

#[cfg(test)]
#[path = "second_factor_tests.rs"]
pub mod tests;
