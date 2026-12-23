use std::{collections::HashSet, sync::Arc};

use crate::postgres::PgPool;
use axum_login::{AuthUser, AuthnBackend, AuthzBackend, UserId};
use time::OffsetDateTime;

use crate::{
    error::ApiError,
    journal::{Event, refused_sign_in},
    models::{Credentials, UserRecord},
    second_factor::{self, Check},
    security::{normalize_email, verify_password},
};

// Backstop against distributed guessing. The Core API applies the progressive delay per
// account and client address, so that a single attacker cannot lock out the real user.
// At 20, four addresses with their free attempts locked any known account
// for everyone. The Core's per-address delay is the brake; this lock only caps a wide
// distributed guess (50 attempts per quarter hour against a 12-character policy).
const MAX_FAILED_LOGINS: i64 = 50;
const LOCK_SECONDS: i64 = 15 * 60;

/// Counts a wrong current password given from a session like a failed sign-in.
pub async fn record_failed_password(pool: &PgPool, user: &UserRecord) -> Result<(), ApiError> {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let attempts: i64 = crate::postgres::query_scalar(
        "UPDATE users \
         SET failed_login_attempts = failed_login_attempts + 1, updated_at = $1 \
         WHERE id = $2 \
         RETURNING failed_login_attempts",
    )
    .bind(now)
    .bind(&user.id)
    .fetch_one(pool)
    .await?;
    if attempts >= MAX_FAILED_LOGINS {
        crate::postgres::query(
            "UPDATE users \
             SET failed_login_attempts = 0, locked_until = $1, updated_at = $2 \
             WHERE id = $3",
        )
        .bind(now + LOCK_SECONDS)
        .bind(now)
        .bind(&user.id)
        .execute(pool)
        .await?;
        locked(user).record(pool).await;
    }
    Ok(())
}

fn locked(user: &UserRecord) -> Event {
    Event::refused("account.locked", "too_many_wrong_passwords")
        .about(user)
        .detail("minutes", LOCK_SECONDS / 60)
}

fn refusal(reason: &'static str) -> Event {
    Event::refused("signin.failed", reason).detail("method", "password")
}

#[derive(Clone)]
pub struct AuthBackend {
    pool: PgPool,
    dummy_password_hash: Arc<String>,
    encryption_key: Option<second_factor::Key>,
}

impl AuthBackend {
    pub fn new(
        pool: PgPool,
        dummy_password_hash: String,
        encryption_key: Option<second_factor::Key>,
    ) -> Self {
        Self {
            pool,
            dummy_password_hash: Arc::new(dummy_password_hash),
            encryption_key,
        }
    }
}

impl AuthUser for UserRecord {
    type Id = String;

    fn id(&self) -> Self::Id {
        self.id.clone()
    }

    fn session_auth_hash(&self) -> &[u8] {
        self.session_version.as_bytes()
    }
}

impl AuthnBackend for AuthBackend {
    type User = UserRecord;
    type Credentials = Credentials;
    type Error = ApiError;

    async fn authenticate(
        &self,
        credentials: Self::Credentials,
    ) -> Result<Option<Self::User>, Self::Error> {
        let email = normalize_email(&credentials.email)?;
        let user = find_user_by_email(&self.pool, &email).await?;
        let encoded = user
            .as_ref()
            .filter(|candidate| matches!(candidate.auth_provider.as_str(), "local" | "both"))
            .map(|candidate| candidate.password_hash.clone())
            .filter(|hash| !hash.is_empty())
            .unwrap_or_else(|| (*self.dummy_password_hash).clone());
        let password_valid = verify_password(credentials.password, encoded).await;
        let now = OffsetDateTime::now_utc().unix_timestamp();

        let Some(previous) = user else {
            let event = refusal("unknown_account").about_address(&email);
            refused_sign_in(event, &self.pool).await;
            return Ok(None);
        };
        let mut tx = self.pool.begin().await?;
        let Some(mut user) = crate::postgres::query_as::<_, UserRecord>(
            "SELECT id, email, display_name, password_hash, auth_provider, session_version, \
             role, is_active, failed_login_attempts, locked_until, last_login_at, \
             created_at, must_change_password \
             FROM users \
             WHERE id = $1 FOR UPDATE",
        )
        .bind(&previous.id)
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(None);
        };
        // A concurrent password reset must not accept credentials verified before it.
        if user.session_version != previous.session_version
            || user.password_hash != previous.password_hash
        {
            tx.rollback().await?;
            let event = refusal("account_changed").about(&user);
            refused_sign_in(event, &self.pool).await;
            return Ok(None);
        }
        let supports_local = matches!(user.auth_provider.as_str(), "local" | "both")
            && !user.password_hash.is_empty();
        if !password_valid
            || !supports_local
            || !user.is_active
            || user.locked_until.is_some_and(|until| until > now)
        {
            // Said to administrators only: the person signing in reads one same answer.
            let reason = if !user.is_active {
                "inactive_account"
            } else if !supports_local {
                "sso_only"
            } else if user.locked_until.is_some_and(|until| until > now) {
                "locked_account"
            } else {
                "wrong_password"
            };
            let mut lock = false;
            if user.is_active
                && supports_local
                && user.locked_until.is_none_or(|until| until <= now)
            {
                let attempts = user.failed_login_attempts + 1;
                if attempts >= MAX_FAILED_LOGINS {
                    crate::postgres::query(
                        "UPDATE users \
                         SET failed_login_attempts = 0, locked_until = $1, updated_at = $2 \
                         WHERE id = $3",
                    )
                    .bind(now + LOCK_SECONDS)
                    .bind(now)
                    .bind(&user.id)
                    .execute(&mut *tx)
                    .await?;
                    lock = true;
                } else {
                    crate::postgres::query(
                        "UPDATE users \
                         SET failed_login_attempts = $1, locked_until = NULL, updated_at = $2 \
                         WHERE id = $3",
                    )
                    .bind(attempts)
                    .bind(now)
                    .bind(&user.id)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            tx.commit().await?;
            refused_sign_in(refusal(reason).about(&user), &self.pool).await;
            if lock {
                locked(&user).record(&self.pool).await;
            }
            return Ok(None);
        }

        // The password is right: only then does the account say it has a second factor, and
        // nothing counts as a success before the code is.
        if second_factor::enabled(&mut tx, &user.id).await? {
            let Some(code) = credentials.code.filter(|code| !code.trim().is_empty()) else {
                return Err(ApiError::Client {
                    status: axum::http::StatusCode::UNAUTHORIZED,
                    code: "second_factor_required",
                    message: "Saisissez le code de votre application.".into(),
                    field: Some("code"),
                });
            };
            let key = self.encryption_key.as_ref();
            match second_factor::check(&mut tx, key, &user.id, &code, now).await? {
                Check::Accepted => {}
                Check::Recovered { left } => {
                    second_factor::recovery_used(&user, left)
                        .write(&mut tx)
                        .await?;
                }
                refused => {
                    tx.commit().await?;
                    let event = refusal(second_factor::refusal_reason(&refused));
                    second_factor::record_refusal(&self.pool, event, &user, &refused).await;
                    return Err(second_factor::refusal_error(
                        &refused,
                        axum::http::StatusCode::UNAUTHORIZED,
                    ));
                }
            }
        }

        crate::postgres::query(
            "UPDATE users \
             SET failed_login_attempts = 0, locked_until = NULL, last_login_at = $1, \
             updated_at = $2 \
             WHERE id = $3",
        )
        .bind(now)
        .bind(now)
        .bind(&user.id)
        .execute(&mut *tx)
        .await?;
        user.failed_login_attempts = 0;
        user.locked_until = None;
        user.last_login_at = Some(now);
        tx.commit().await?;
        Ok(Some(user))
    }

    async fn get_user(&self, user_id: &UserId<Self>) -> Result<Option<Self::User>, Self::Error> {
        Ok(find_user_by_id(&self.pool, user_id)
            .await?
            .filter(|user| user.is_active))
    }
}

impl AuthzBackend for AuthBackend {
    type Permission = String;

    async fn get_user_permissions(
        &self,
        user: &Self::User,
    ) -> Result<HashSet<Self::Permission>, Self::Error> {
        let mut permissions = HashSet::new();
        if user.role == "admin" {
            permissions.insert("admin:users".into());
            permissions.insert("admin:settings".into());
        }
        Ok(permissions)
    }
}

pub async fn find_user_by_id(pool: &PgPool, id: &str) -> Result<Option<UserRecord>, ApiError> {
    Ok(
        crate::postgres::query_as::<_, UserRecord>(crate::models::USER_SELECT_BY_ID)
            .bind(id)
            .fetch_optional(pool)
            .await?,
    )
}

/// The same account as the caller's transaction sees it.
pub async fn find_user_in(
    connection: &mut crate::postgres::PgConnection,
    id: &str,
) -> Result<Option<UserRecord>, ApiError> {
    Ok(
        crate::postgres::query_as::<_, UserRecord>(crate::models::USER_SELECT_BY_ID)
            .bind(id)
            .fetch_optional(connection)
            .await?,
    )
}

pub async fn find_user_by_email(
    pool: &PgPool,
    email: &str,
) -> Result<Option<UserRecord>, ApiError> {
    Ok(
        crate::postgres::query_as::<_, UserRecord>(crate::models::USER_SELECT_BY_EMAIL)
            .bind(email)
            .fetch_optional(pool)
            .await?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{hash_password, random_token};
    use uuid::Uuid;

    fn strong_test_password() -> String {
        format!("Aa1!{}", random_token())
    }

    async fn backend_with_local_user() -> (AuthBackend, PgPool, String, String) {
        let database_url = crate::db::test_database().await;
        let pool = crate::db::test_connect(&database_url)
            .await
            .expect("database");
        let password = strong_test_password();
        let password_hash = hash_password(password.clone())
            .await
            .expect("password hash");
        let dummy_hash = hash_password(random_token()).await.expect("dummy hash");
        let id = Uuid::new_v4().to_string();
        let now = OffsetDateTime::now_utc().unix_timestamp();
        crate::postgres::query(
            "INSERT INTO users(id, email, display_name, password_hash, auth_provider, \
             session_version, role, is_active, created_at, updated_at) \
             VALUES ($1, 'alice@example.com', 'Alice', $2, 'local', $3, 'member', TRUE, $4, \
             $5)",
        )
        .bind(&id)
        .bind(password_hash)
        .bind(random_token())
        .bind(now)
        .bind(now)
        .execute(&pool)
        .await
        .expect("user");
        (
            AuthBackend::new(pool.clone(), dummy_hash, None),
            pool,
            id,
            password,
        )
    }

    fn credentials(password: &str) -> Credentials {
        Credentials {
            email: "alice@example.com".into(),
            password: password.into(),
            code: None,
        }
    }

    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn successful_login_resets_failures_and_the_backstop_locks_the_account() {
        let (backend, pool, id, password) = backend_with_local_user().await;
        let wrong_password = strong_test_password();

        for _ in 0..MAX_FAILED_LOGINS - 1 {
            assert!(
                backend
                    .authenticate(credentials(&wrong_password))
                    .await
                    .expect("failed authentication")
                    .is_none()
            );
        }
        assert!(
            backend
                .authenticate(credentials(&password))
                .await
                .expect("successful authentication")
                .is_some()
        );
        assert_eq!(
            crate::postgres::query_scalar::<_, i64>(
                "SELECT failed_login_attempts FROM users WHERE id = $1"
            )
            .bind(&id)
            .fetch_one(&pool)
            .await
            .expect("attempt count"),
            0
        );

        for _ in 0..MAX_FAILED_LOGINS {
            assert!(
                backend
                    .authenticate(credentials(&wrong_password))
                    .await
                    .expect("failed authentication")
                    .is_none()
            );
        }
        assert!(
            backend
                .authenticate(credentials(&password))
                .await
                .expect("locked authentication")
                .is_none()
        );
        let locked_until =
            crate::postgres::query_scalar::<_, i64>("SELECT locked_until FROM users WHERE id = $1")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .expect("lock deadline");
        assert!(locked_until > OffsetDateTime::now_utc().unix_timestamp());
    }

    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn unknown_inactive_and_sso_only_accounts_never_authenticate_locally() {
        let (backend, pool, id, password) = backend_with_local_user().await;
        assert!(
            backend
                .authenticate(Credentials {
                    email: "missing@example.com".into(),
                    password: password.clone(),
                    code: None,
                })
                .await
                .expect("unknown authentication")
                .is_none()
        );

        crate::postgres::query("UPDATE users SET is_active = FALSE WHERE id = $1")
            .bind(&id)
            .execute(&pool)
            .await
            .expect("deactivate user");
        assert!(
            backend
                .authenticate(credentials(&password))
                .await
                .expect("inactive authentication")
                .is_none()
        );

        crate::postgres::query(
            "UPDATE users SET is_active = TRUE, auth_provider = 'oidc' WHERE id = $1",
        )
        .bind(&id)
        .execute(&pool)
        .await
        .expect("switch provider");
        assert!(
            backend
                .authenticate(credentials(&password))
                .await
                .expect("SSO-only authentication")
                .is_none()
        );
    }
    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn concurrent_failed_logins_accumulate_across_instances() {
        let (first, pool, id, _) = backend_with_local_user().await;
        let second = AuthBackend::new(
            pool.clone(),
            first.dummy_password_hash.as_ref().clone(),
            None,
        );
        let mut pending = Vec::new();
        for index in 0..MAX_FAILED_LOGINS {
            let backend = if index % 2 == 0 {
                first.clone()
            } else {
                second.clone()
            };
            pending.push(tokio::spawn(async move {
                backend
                    .authenticate(credentials("invalid_password"))
                    .await
                    .unwrap()
            }));
        }
        for task in pending {
            assert!(task.await.unwrap().is_none());
        }
        let user = find_user_by_id(&pool, &id).await.unwrap().unwrap();
        assert!(
            user.locked_until
                .is_some_and(|until| until > time::OffsetDateTime::now_utc().unix_timestamp())
        );
        assert_eq!(user.failed_login_attempts, 0);
    }
}
