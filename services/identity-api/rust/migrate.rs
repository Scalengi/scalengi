//! `scalengi-identity-api migrate`: applies the identity schema with the operator role.
//!
//! Same order, digests, advisory lock and grants as `scripts/migrate-identity.py`, so an
//! installation from the published image needs neither the repository nor Python. The
//! runtime role `identity_app` never runs DDL; this command reads the migrator URL from
//! `SCALENGI_IDENTITY_MIGRATION_DATABASE_URL` (or its `_FILE` variant).
use crate::postgres::{PgPoolOptions, query, query_scalar, raw_sql};
use sha2::{Digest, Sha256};

const MIGRATIONS: [(i64, &str); 6] = [
    (1, include_str!("../migrations/001-identity.sql")),
    (
        2,
        include_str!("../migrations/002-forced-password-change.sql"),
    ),
    (3, include_str!("../migrations/003-security-events.sql")),
    (4, include_str!("../migrations/004-session-devices.sql")),
    (5, include_str!("../migrations/005-security-chain.sql")),
    (6, include_str!("../migrations/006-second-factor.sql")),
];

pub(crate) fn url() -> Result<String, String> {
    const NAME: &str = "SCALENGI_IDENTITY_MIGRATION_DATABASE_URL";
    if let Ok(path) = std::env::var(format!("{NAME}_FILE")) {
        return std::fs::read_to_string(path)
            .map(|value| value.trim().to_owned())
            .map_err(|_| format!("{NAME}_FILE is not readable"));
    }
    std::env::var(NAME).map_err(|_| format!("{NAME} is required"))
}

fn failed(step: impl std::fmt::Display) -> impl Fn(crate::postgres::Error) -> String {
    move |error| format!("{step}: {error}")
}

fn digest(source: &str) -> String {
    Sha256::digest(source.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub async fn run() -> Result<i64, String> {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&url()?)
        .await
        .map_err(|_| "identity database unreachable with the migration role".to_owned())?;
    let mut tx = pool.begin().await.map_err(failed("transaction"))?;
    query("SELECT pg_advisory_xact_lock(1935897190)")
        .execute(&mut *tx)
        .await
        .map_err(failed("lock"))?;
    query("CREATE TABLE IF NOT EXISTS identity_schema_versions (version BIGINT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())")
        .execute(&mut *tx)
        .await
        .map_err(failed("registry"))?;
    for (version, source) in MIGRATIONS {
        let expected = digest(source);
        let recorded: Option<String> =
            query_scalar("SELECT sha256 FROM identity_schema_versions WHERE version = $1")
                .bind(version)
                .fetch_optional(&mut *tx)
                .await
                .map_err(failed("registry"))?;
        match recorded {
            Some(found) if found == expected => continue,
            Some(_) => return Err(format!("identity migration {version}: checksum mismatch")),
            None => {}
        }
        raw_sql(source)
            .execute(&mut *tx)
            .await
            .map_err(failed(format!("identity migration {version}")))?;
        query("INSERT INTO identity_schema_versions(version, sha256) VALUES ($1, $2)")
            .bind(version)
            .bind(&expected)
            .execute(&mut *tx)
            .await
            .map_err(failed("registry"))?;
    }
    raw_sql(
        "GRANT \
         SELECT, INSERT, UPDATE, DELETE ON users, oidc_identities, settings, \
         tower_sessions, second_factors, recovery_codes TO identity_app; GRANT \
         SELECT ON identity_schema_versions TO identity_app; GRANT \
         SELECT, INSERT ON security_events TO identity_app; GRANT \
         SELECT ON security_chain TO identity_app; GRANT \
         EXECUTE ON FUNCTION purge_security_events(), seal_security_events() TO identity_app;",
    )
    .execute(&mut *tx)
    .await
    .map_err(failed("grants"))?;
    tx.commit().await.map_err(failed("commit"))?;
    Ok(MIGRATIONS[MIGRATIONS.len() - 1].0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_latest_migration_is_the_schema_the_service_requires() {
        assert_eq!(
            super::MIGRATIONS.last().map(|m| m.0),
            Some(crate::db::SCHEMA_VERSION)
        );
    }
}
