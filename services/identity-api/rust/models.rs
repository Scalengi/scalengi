use crate::postgres::FromRow;
use serde::{Deserialize, Serialize};

pub const USER_SELECT_BY_ID: &str = "SELECT id, email, display_name, password_hash, auth_provider, session_version, \
     role, is_active, failed_login_attempts, locked_until, last_login_at, \
     created_at, must_change_password \
     FROM users \
     WHERE id = $1";
pub const USER_SELECT_BY_EMAIL: &str = "SELECT id, email, display_name, password_hash, auth_provider, session_version, \
     role, is_active, failed_login_attempts, locked_until, last_login_at, \
     created_at, must_change_password \
     FROM users \
     WHERE lower(email) = lower( $1)";

#[derive(Clone, Debug)]
pub struct UserRecord {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub password_hash: String,
    pub auth_provider: String,
    pub session_version: String,
    pub role: String,
    pub is_active: bool,
    pub failed_login_attempts: i64,
    pub locked_until: Option<i64>,
    pub last_login_at: Option<i64>,
    pub created_at: i64,
    /// A password set by an administrator is changed at sign-in.
    pub must_change_password: bool,
}

impl<'r> FromRow<'r, sqlx_postgres::PgRow> for UserRecord {
    fn from_row(row: &'r sqlx_postgres::PgRow) -> Result<Self, crate::postgres::Error> {
        use crate::postgres::Row;
        Ok(Self {
            id: row.try_get("id")?,
            email: row.try_get("email")?,
            display_name: row.try_get("display_name")?,
            password_hash: row.try_get("password_hash")?,
            auth_provider: row.try_get("auth_provider")?,
            session_version: row.try_get("session_version")?,
            role: row.try_get("role")?,
            is_active: row.try_get("is_active")?,
            failed_login_attempts: row.try_get("failed_login_attempts")?,
            locked_until: row.try_get("locked_until")?,
            last_login_at: row.try_get("last_login_at")?,
            created_at: row.try_get("created_at")?,
            must_change_password: row.try_get("must_change_password")?,
        })
    }
}

/// The public columns of an account, the only ones a list reads.
pub const PUBLIC_USER_COLUMNS: &str = "id, email, display_name, role, auth_provider, is_active, \
     last_login_at, created_at, must_change_password";

impl<'r> FromRow<'r, sqlx_postgres::PgRow> for PublicUser {
    fn from_row(row: &'r sqlx_postgres::PgRow) -> Result<Self, crate::postgres::Error> {
        use crate::postgres::Row;
        Ok(Self {
            id: row.try_get("id")?,
            email: row.try_get("email")?,
            display_name: row.try_get("display_name")?,
            role: row.try_get("role")?,
            auth_provider: row.try_get("auth_provider")?,
            is_active: row.try_get("is_active")?,
            last_login_at: row.try_get("last_login_at")?,
            created_at: row.try_get("created_at")?,
            must_change_password: row.try_get("must_change_password")?,
        })
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicUser {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub role: String,
    pub auth_provider: String,
    pub is_active: bool,
    pub last_login_at: Option<i64>,
    pub created_at: i64,
    pub must_change_password: bool,
}

impl From<UserRecord> for PublicUser {
    fn from(user: UserRecord) -> Self {
        Self {
            id: user.id,
            email: user.email,
            display_name: user.display_name,
            role: user.role,
            auth_provider: user.auth_provider,
            is_active: user.is_active,
            last_login_at: user.last_login_at,
            created_at: user.created_at,
            must_change_password: user.must_change_password,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Credentials {
    pub email: String,
    pub password: String,
    /// The second factor of an account that has one, or one of its recovery codes.
    pub code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterInput {
    pub email: String,
    pub display_name: String,
    pub password: String,
    /// Required only to claim the first administrator account.
    pub setup_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    pub display_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasswordInput {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdminCreateUserInput {
    pub email: String,
    pub display_name: String,
    pub password: Option<String>,
    pub role: String,
    pub auth_provider: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdminUpdateUserInput {
    pub display_name: Option<String>,
    pub role: Option<String>,
    pub is_active: Option<bool>,
    pub password: Option<String>,
    pub auth_provider: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistrationSettingInput {
    pub enabled: bool,
}
