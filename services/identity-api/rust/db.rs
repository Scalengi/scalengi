use crate::error::ApiError;
use crate::postgres::{PgPool, PgPoolOptions, Postgres, Transaction};

/// Latest identity schema; scripts/migrate-identity.py applies every file up to it.
pub const SCHEMA_VERSION: i64 = 6;

pub async fn connect(url: &str) -> Result<PgPool, ApiError> {
    let pool = PgPoolOptions::new()
        .max_connections(16)
        .acquire_timeout(std::time::Duration::from_secs(5))
        .after_connect(|conn, _| {
            Box::pin(async move {
                crate::postgres::query("SET statement_timeout = '10s'")
                    .execute(&mut *conn)
                    .await?;
                crate::postgres::query("SET lock_timeout = '5s'")
                    .execute(&mut *conn)
                    .await?;
                Ok(())
            })
        })
        .connect(url)
        .await?;
    let unsafe_role: bool = crate::postgres::query_scalar(
        "SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb \
         OR rolreplication OR has_database_privilege(current_user, current_database(), \
         'CREATE') OR has_schema_privilege(current_user, 'public', 'CREATE') \
         OR EXISTS (SELECT 1 FROM pg_class c \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname IN ('public','tower_sessions') \
         AND pg_has_role(current_user, c.relowner, 'MEMBER')) \
         FROM pg_roles \
         WHERE rolname = current_user",
    )
    .fetch_one(&pool)
    .await?;
    if unsafe_role {
        return Err(ApiError::Internal(
            "identity runtime requires a restricted SQL role".into(),
        ));
    }
    let version: i64 =
        crate::postgres::query_scalar("SELECT max(version) FROM identity_schema_versions")
            .fetch_one(&pool)
            .await?;
    // 002 adds the forced password change, 003 the security journal.
    if version != SCHEMA_VERSION {
        return Err(ApiError::Internal(
            "unsupported identity schema version".into(),
        ));
    }
    Ok(pool)
}

// Rare global identity administration serializes bootstrap and last-admin decisions.
// Authentication uses a per-account row lock instead.
pub async fn administration(
    pool: &PgPool,
) -> Result<Transaction<'_, Postgres>, crate::postgres::Error> {
    let mut tx = pool.begin().await?;
    crate::postgres::query("SELECT pg_advisory_xact_lock(1935897191)")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

#[cfg(test)]
pub async fn test_database() -> String {
    let base =
        std::env::var("SCALENGI_IDENTITY_TEST_DATABASE_URL").expect("dedicated test URL required");
    let owner = PgPoolOptions::new()
        .max_connections(1)
        .connect(&base)
        .await
        .expect("test owner");
    let schema = format!("test_{}", uuid::Uuid::new_v4().simple());
    // This test-only identifier consists of a fixed prefix and a generated UUID.
    let mut query =
        crate::postgres::QueryBuilder::<crate::postgres::Postgres>::new("CREATE SCHEMA ");
    query.push(&schema);
    query.build().execute(&owner).await.expect("test schema");
    owner.close().await;
    let mut url = oauth2::reqwest::Url::parse(&base).expect("test URL");
    url.query_pairs_mut()
        .append_pair("options", &format!("-csearch_path={schema}"));
    url.to_string()
}

#[cfg(test)]
pub async fn test_connect(url: &str) -> Result<PgPool, ApiError> {
    let pool = PgPoolOptions::new().max_connections(8).connect(url).await?;
    crate::postgres::raw_sql(include_str!("../migrations/001-identity.sql"))
        .execute(&pool)
        .await?;
    crate::postgres::raw_sql(include_str!("../migrations/002-forced-password-change.sql"))
        .execute(&pool)
        .await?;
    crate::postgres::raw_sql(include_str!("../migrations/003-security-events.sql"))
        .execute(&pool)
        .await?;
    crate::postgres::raw_sql(include_str!("../migrations/004-session-devices.sql"))
        .execute(&pool)
        .await?;
    crate::postgres::raw_sql(include_str!("../migrations/005-security-chain.sql"))
        .execute(&pool)
        .await?;
    crate::postgres::raw_sql(include_str!("../migrations/006-second-factor.sql"))
        .execute(&pool)
        .await?;
    Ok(pool)
}

pub async fn authorized_administration<'a>(
    pool: &'a PgPool,
    actor: &crate::models::UserRecord,
) -> Result<Transaction<'a, Postgres>, ApiError> {
    let mut tx = administration(pool).await?;
    let current = crate::postgres::query_as::<_, crate::models::UserRecord>(
        "SELECT id, email, display_name, password_hash, auth_provider, session_version, \
         role, is_active, failed_login_attempts, locked_until, last_login_at, \
         created_at, must_change_password \
         FROM users \
         WHERE id = $1 FOR SHARE",
    )
    .bind(&actor.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::unauthorized)?;
    if !current.is_active || current.session_version != actor.session_version {
        return Err(ApiError::unauthorized());
    }
    if current.role != "admin" {
        return Err(ApiError::forbidden("Administration requise."));
    }
    Ok(tx)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn runtime_refuses_operator_and_cannot_change_schema() {
        let owner = std::env::var("SCALENGI_IDENTITY_TEST_DATABASE_URL").unwrap();
        assert!(connect(&owner).await.is_err());
        let url = std::env::var("SCALENGI_IDENTITY_TEST_APP_DATABASE_URL").unwrap();
        let pool = connect(&url).await.unwrap();
        assert!(
            crate::postgres::query("CREATE TABLE forbidden_runtime_ddl(id integer)")
                .execute(&pool)
                .await
                .is_err()
        );
        assert!(
            crate::postgres::query("SELECT * FROM pg_authid")
                .fetch_all(&pool)
                .await
                .is_err()
        );
        assert!(
            crate::postgres::query("UPDATE identity_schema_versions SET version = 4")
                .execute(&pool)
                .await
                .is_err()
        );
        // The security journal only grows: the runtime adds, reads, and asks for the
        // retention; it edits and removes nothing by itself.
        crate::journal::Event::new("signin.succeeded")
            .record(&pool)
            .await;
        let stored: i64 = crate::postgres::query_scalar("SELECT count(*) FROM security_events")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(stored > 0);
        for forbidden in [
            "UPDATE security_events SET action = 'signin.other'",
            "DELETE FROM security_events",
            "TRUNCATE security_events",
        ] {
            assert!(
                crate::postgres::raw_sql(forbidden)
                    .execute(&pool)
                    .await
                    .is_err()
            );
        }
        assert_eq!(crate::journal::purge(&pool).await.unwrap(), 0);
    }
}
