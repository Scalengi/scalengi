//! Operator-only schema migrations, verified by SHA-256. The runtime never runs DDL.
use crate::extension::Extension;
use crate::infrastructure::digest::sha256;
use serde::Deserialize;
use sqlx_core::{connection::Connection, raw_sql::raw_sql, row::Row, sql_str::AssertSqlSafe};
use sqlx_postgres::PgConnection;
use std::collections::HashMap;
use std::sync::Arc;

const LOCK: i64 = 72641401;
const CORE_SOURCES: &[&str] = &[
    include_str!("../../../../db/migrations/001-baseline.sql"),
    include_str!("../../../../db/migrations/002-patch-1-0-1.sql"),
    include_str!("../../../../db/migrations/003-single-draft.sql"),
    include_str!("../../../../db/migrations/004-approval-follows-draft.sql"),
    include_str!("../../../../db/migrations/005-validation-workflows.sql"),
    include_str!("../../../../db/migrations/006-one-document-without-workflow.sql"),
    include_str!("../../../../db/migrations/007-version-restore-and-removal.sql"),
    include_str!("../../../../db/migrations/008-contributors-await-no-decision.sql"),
    include_str!("../../../../db/migrations/009-parallel-approval.sql"),
    include_str!("../../../../db/migrations/010-function-aliases.sql"),
    include_str!("../../../../db/migrations/011-external-links.sql"),
    include_str!("../../../../db/migrations/015-inventory-browse-mode.sql"),
    include_str!("../../../../db/migrations/016-catalog-inventory-scopes.sql"),
    include_str!("../../../../db/migrations/020-two-way-relations.sql"),
    include_str!("../../../../db/migrations/022-multilingual-content.sql"),
    include_str!("../../../../db/migrations/024-audit-chain.sql"),
];

#[derive(Debug, Deserialize)]
pub struct Entry {
    pub version: String,
    pub file: String,
    pub sha256: String,
}
#[derive(Deserialize)]
struct Moved {
    version: String,
    extension: String,
    sha256: String,
}
#[derive(Deserialize)]
struct Manifest {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    migrations: Vec<Entry>,
    #[serde(default)]
    moved: Vec<Moved>,
}

type Outcome<T> = std::result::Result<T, String>;

fn database(error: sqlx_core::error::Error) -> String {
    // A migration that refuses to go on says why, in a message written in its own file.
    if let sqlx_core::error::Error::Database(raised) = &error
        && raised.code().as_deref() == Some("P0001")
    {
        return raised.message().to_owned();
    }
    // Driver messages can carry connection details.
    "Migration database operation failed".to_owned()
}

/// Files come from the repository and end with an explicit COMMIT; values are validated metadata.
fn checked(entries: Vec<(&Entry, &'static str)>) -> Outcome<Vec<(String, String, String)>> {
    let mut verified = Vec::new();
    for (entry, source) in entries {
        let version_ok =
            entry.version.len() == 3 && entry.version.bytes().all(|c| c.is_ascii_digit());
        let digest_ok = entry.sha256.len() == 64
            && entry
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
        if !version_ok || !digest_ok {
            return Err("Invalid migration manifest".to_owned());
        }
        if sha256(source) != entry.sha256 {
            return Err(format!("Migration checksum mismatch: {}", entry.version));
        }
        if !source.trim_end().ends_with("COMMIT;") {
            return Err(format!(
                "Migration must commit explicitly: {}",
                entry.version
            ));
        }
        verified.push((
            entry.version.clone(),
            entry.sha256.clone(),
            source.to_owned(),
        ));
    }
    Ok(verified)
}

/// The statements of a Core migration without its own transaction: all the pending ones
/// share a single one, so a failure leaves the schema the previous version knows.
fn body(source: &str) -> Outcome<String> {
    let markers = |marker| source.lines().filter(|line| line.trim() == marker).count();
    if markers("BEGIN;") != 1 || markers("COMMIT;") != 1 {
        return Err("A migration opens and commits one transaction".to_owned());
    }
    Ok(source
        .lines()
        .filter(|line| !["BEGIN;", "COMMIT;"].contains(&line.trim()))
        .fold(String::new(), |sql, line| sql + line + "\n"))
}

fn with_receipt(source: &str, receipt: &str) -> Outcome<String> {
    let body = source
        .trim_end()
        .strip_suffix("COMMIT;")
        .ok_or("Migration must commit explicitly")?;
    Ok(format!("{body}{receipt}\nCOMMIT;"))
}

async fn execute(connection: &mut PgConnection, sql: String) -> Outcome<()> {
    raw_sql(AssertSqlSafe(sql))
        .execute(connection)
        .await
        .map(|_| ())
        .map_err(database)
}

async fn pairs(
    connection: &mut PgConnection,
    sql: &'static str,
) -> Outcome<HashMap<String, Option<String>>> {
    let rows = sqlx_core::query::query(sql)
        .fetch_all(connection)
        .await
        .map_err(database)?;
    rows.iter()
        .map(|row| {
            Ok((
                row.try_get::<String, _>("version").map_err(database)?,
                row.try_get::<Option<String>, _>("sha256")
                    .map_err(database)?,
            ))
        })
        .collect()
}

async fn core(connection: &mut PgConnection, manifest: &Manifest, adopt: bool) -> Outcome<usize> {
    if manifest.schema_version != 1 || manifest.migrations.len() != CORE_SOURCES.len() {
        return Err("Unsupported migration manifest".to_owned());
    }
    let sources = manifest
        .migrations
        .iter()
        .zip(CORE_SOURCES.iter().copied())
        .collect();
    let migrations = checked(sources)?;
    execute(
        connection,
        "CREATE TABLE IF NOT EXISTS schema_migration_checksums (version text PRIMARY KEY, sha256 text NOT NULL)".to_owned(),
    )
    .await?;
    let exists: Option<String> = sqlx_core::query_scalar::query_scalar(
        "SELECT to_regclass('public.schema_migrations')::text",
    )
    .fetch_one(&mut *connection)
    .await
    .map_err(database)?;
    let applied = if exists.is_some() {
        pairs(
            connection,
            "SELECT m.version, c.sha256 \
             FROM schema_migrations m \
             LEFT JOIN schema_migration_checksums c USING(version)",
        )
        .await?
    } else {
        HashMap::new()
    };
    // Validate all prior history before applying anything.
    for (version, digest) in &applied {
        let known = migrations
            .iter()
            .find(|(candidate, ..)| candidate == version)
            .map(|(_, sha, _)| sha)
            .or_else(|| {
                manifest
                    .moved
                    .iter()
                    .find(|m| &m.version == version)
                    .map(|m| &m.sha256)
            });
        let Some(known) = known else {
            return Err(format!("Applied migration changed: {version}"));
        };
        if digest.as_ref().is_some_and(|digest| digest != known) {
            return Err(format!("Applied migration changed: {version}"));
        }
        if digest.is_none() && !adopt {
            return Err(format!(
                "Missing checksum for {version}; verify the historical schema before explicit --adopt-existing"
            ));
        }
        if digest.is_none() {
            execute(
                connection,
                format!(
                    "INSERT INTO schema_migration_checksums(version,sha256) \
                     VALUES('{version}','{known}')"
                ),
            )
            .await?;
        }
    }
    let mut steps = Vec::new();
    for (version, digest, source) in &migrations {
        if !applied.contains_key(version) {
            // What a file sets or defers must not reach the next one, as when each
            // committed on its own: later table changes refuse pending trigger events.
            steps.push((
                version,
                format!(
                    "{}INSERT INTO schema_migration_checksums(version,sha256) \
                     VALUES('{version}','{digest}');\n\
                     SET CONSTRAINTS ALL IMMEDIATE;\n\
                     RESET client_min_messages;\n\
                     RESET row_security;",
                    body(source)?
                ),
            ));
        }
    }
    // Move, once, the history of migrations now owned by an extension.
    for moved in &manifest.moved {
        if applied.contains_key(&moved.version) {
            let (extension, version, digest) = (&moved.extension, &moved.version, &moved.sha256);
            steps.push((
                version,
                format!(
                    "INSERT INTO extension_migrations(extension,version,sha256) \
                     VALUES('{extension}','{version}','{digest}');\n\
                     DELETE FROM schema_migration_checksums WHERE version='{version}';\n\
                     DELETE FROM schema_migrations WHERE version='{version}';"
                ),
            ));
        }
    }
    if !steps.is_empty() {
        execute(connection, "BEGIN".to_owned()).await?;
        for (version, sql) in steps {
            if let Err(error) = execute(connection, sql).await {
                execute(connection, "ROLLBACK".to_owned()).await?;
                return Err(format!(
                    "Migration {version} stopped: {error}\n\
                     No migration was applied: the database is as the previous version left it."
                ));
            }
        }
        execute(connection, "COMMIT".to_owned()).await?;
    }
    execute(
        connection,
        "GRANT SELECT ON schema_migration_checksums TO scalengi_app".to_owned(),
    )
    .await?;
    Ok(migrations.len())
}

async fn extension(
    connection: &mut PgConnection,
    extension: &dyn Extension,
    moved: &[String],
) -> Outcome<(String, usize)> {
    let manifest: crate::extension::ExtensionManifest = serde_json::from_str(extension.manifest())
        .map_err(|_| "Invalid extension manifest".to_owned())?;
    if !manifest
        .id
        .bytes()
        .all(|c| c.is_ascii_lowercase() || c == b'-')
    {
        return Err("Invalid extension manifest".to_owned());
    }
    let sources = extension.migrations();
    if sources.len() != manifest.migrations.len() {
        return Err("Invalid extension manifest".to_owned());
    }
    let migrations = checked(
        manifest
            .migrations
            .iter()
            .zip(sources.iter().copied())
            .collect(),
    )?;
    let id = &manifest.id;
    let rows = sqlx_core::query::query(
        "SELECT version, sha256 FROM extension_migrations WHERE extension=$1",
    )
    .bind(id)
    .fetch_all(&mut *connection)
    .await
    .map_err(database)?;
    let mut applied = HashMap::new();
    for row in &rows {
        applied.insert(
            row.try_get::<String, _>("version").map_err(database)?,
            row.try_get::<String, _>("sha256").map_err(database)?,
        );
    }
    for (version, digest) in &applied {
        if !migrations
            .iter()
            .any(|(v, sha, _)| v == version && sha == digest)
        {
            return Err(format!("Applied migration changed: {id} {version}"));
        }
    }
    for (version, digest, source) in &migrations {
        if !applied.contains_key(version) {
            // Immutable files still record themselves in the Core history: move that receipt.
            let receipt = format!(
                "INSERT INTO extension_migrations(extension,version,sha256) \
                 VALUES('{id}','{version}','{digest}');"
            );
            // Only a file that once belonged to the Core records itself there: that receipt
            // moves. A later extension version must never erase a Core version of the same number.
            let receipt = if moved.contains(version) {
                format!("{receipt}\nDELETE FROM schema_migrations WHERE version='{version}';")
            } else {
                receipt
            };
            execute(connection, with_receipt(source, &receipt)?).await?;
        }
    }
    Ok((manifest.id, migrations.len()))
}

/// The operator's connection, shared by the commands an operator runs.
pub(super) fn operator_url() -> Outcome<String> {
    match std::env::var("MIGRATION_DATABASE_URL_FILE") {
        Ok(path) => std::fs::read_to_string(path)
            .map(|url| url.trim().to_owned())
            .map_err(|_| "MIGRATION_DATABASE_URL_FILE is not readable".to_owned()),
        Err(_) => std::env::var("MIGRATION_DATABASE_URL").map_err(|_| {
            "MIGRATION_DATABASE_URL required; never use the runtime role for DDL".to_owned()
        }),
    }
}

/// Runs under the migrator role named by `MIGRATION_DATABASE_URL`; never the runtime role.
pub async fn run(extensions: &[Arc<dyn Extension>], arguments: &[String]) -> Outcome<()> {
    let url = operator_url()?;
    let adopt = arguments.iter().any(|a| a == "--adopt-existing");
    let core_only = arguments.iter().any(|a| a == "--core-only");
    let manifest: Manifest = serde_json::from_str(include_str!("../../../../db/manifest.json"))
        .map_err(|_| "Invalid migration manifest")?;
    let mut connection = PgConnection::connect(&url).await.map_err(database)?;
    sqlx_core::query::query("SELECT pg_advisory_lock($1)")
        .bind(LOCK)
        .execute(&mut connection)
        .await
        .map_err(database)?;
    let role: String = sqlx_core::query_scalar::query_scalar("SELECT current_user::text")
        .fetch_one(&mut connection)
        .await
        .map_err(database)?;
    // Neither the application principal nor the principal of an extension service.
    let runtime = extensions.iter().any(|item| {
        serde_json::from_str::<crate::extension::ExtensionManifest>(item.manifest())
            .is_ok_and(|manifest| role == format!("scalengi_{}", manifest.id.replace('-', "_")))
    });
    if role == "scalengi_app" || runtime {
        return Err("Runtime role cannot migrate".to_owned());
    }
    let count = core(&mut connection, &manifest, adopt).await?;
    println!("Database migrations and checksums verified: {count}");
    if !core_only {
        for item in extensions {
            let moved: Vec<String> = manifest
                .moved
                .iter()
                .map(|entry| entry.version.clone())
                .collect();
            let (id, count) = self::extension(&mut connection, item.as_ref(), &moved).await?;
            println!("Extension {id} migrations verified: {count}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{CORE_SOURCES, Manifest, body, checked};

    #[test]
    fn embedded_core_migrations_match_their_manifest() -> Result<(), String> {
        let manifest: Manifest = serde_json::from_str(include_str!("../../../../db/manifest.json"))
            .map_err(|e| e.to_string())?;
        assert_eq!(manifest.migrations.len(), CORE_SOURCES.len());
        checked(
            manifest
                .migrations
                .iter()
                .zip(CORE_SOURCES.iter().copied())
                .collect(),
        )?;
        Ok(())
    }

    #[test]
    fn every_core_migration_can_join_the_shared_transaction() -> Result<(), String> {
        for source in CORE_SOURCES {
            assert!(!body(source)?.contains("COMMIT;"));
        }
        assert!(body("BEGIN;\nSELECT 1;\nCOMMIT;\nBEGIN;\nCOMMIT;").is_err());
        Ok(())
    }
}
