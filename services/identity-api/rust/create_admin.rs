//! `scalengi-identity-api create-admin --email <address> [--name <display name>]`
//!
//! Creates a local administrator from inside the identity container, for the
//! first account of an installation or to recover access. Running it needs
//! access to the Docker host, which already grants full control of the
//! installation. The password is generated, printed once and must be changed at
//! the first sign-in.

use time::OffsetDateTime;
use uuid::Uuid;

use crate::security::{
    hash_password, normalize_email, random_token, validate_display_name, validate_password,
};

pub struct Created {
    pub email: String,
    pub password: String,
}

pub async fn run(arguments: &[String]) -> Result<Created, String> {
    let (email, name) = parse(arguments)?;
    let url = crate::config::database_url_from_env()
        .map_err(|cause| format!("{cause}: run this inside the identity container"))?;
    let pool = crate::db::connect(&url)
        .await
        .map_err(|_| "cannot reach the identity database".to_owned())?;
    let created = create(&pool, &email, &name, false).await;
    pool.close().await;
    created?.ok_or_else(|| "no account created".to_owned())
}

fn parse(arguments: &[String]) -> Result<(String, String), String> {
    let usage =
        "usage: scalengi-identity-api create-admin --email <address> [--name <display name>]";
    let mut email = None;
    let mut name = "Administrator".to_owned();
    let mut rest = arguments.iter();
    while let Some(argument) = rest.next() {
        match argument.as_str() {
            "--email" => email = rest.next().cloned(),
            "--name" => name = rest.next().cloned().ok_or(usage)?,
            _ => return Err(usage.into()),
        }
    }
    Ok((email.ok_or(usage)?, name))
}

/// With `first_only`, creates nothing (`Ok(None)`) once any account exists.
pub(crate) async fn create(
    pool: &crate::postgres::PgPool,
    email: &str,
    name: &str,
    first_only: bool,
) -> Result<Option<Created>, String> {
    let email = normalize_email(email).map_err(|error| error.to_string())?;
    let display_name = validate_display_name(name).map_err(|error| error.to_string())?;
    // 43 random URL-safe characters, plus one of each class the password rules ask for.
    let password = format!("{}-Aa7", random_token());
    validate_password(&password, &email).map_err(|error| error.to_string())?;
    let password_hash = hash_password(password.clone())
        .await
        .map_err(|error| error.to_string())?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut tx = crate::db::administration(pool)
        .await
        .map_err(database_error)?;
    if first_only {
        let accounts = crate::postgres::query_scalar::<_, i64>("SELECT COUNT(*) FROM users")
            .fetch_one(&mut *tx)
            .await
            .map_err(database_error)?;
        if accounts > 0 {
            return Ok(None);
        }
    }
    let taken =
        crate::postgres::query_scalar::<_, i64>("SELECT COUNT(*) FROM users WHERE email = $1")
            .bind(&email)
            .fetch_one(&mut *tx)
            .await
            .map_err(database_error)?;
    if taken > 0 {
        return Err(format!("an account already uses {email}"));
    }
    let id = Uuid::new_v4().to_string();
    crate::postgres::query(
        "INSERT INTO users(id, email, display_name, password_hash, auth_provider, \
         session_version, role, is_active, created_at, updated_at, must_change_password) \
         VALUES ($1, $2, $3, $4, 'local', $5, 'admin', TRUE, $6, $6, TRUE)",
    )
    .bind(&id)
    .bind(&email)
    .bind(display_name)
    .bind(password_hash)
    .bind(random_token())
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?;
    // The installation token, if one is configured, can no longer create a first account.
    crate::postgres::query("UPDATE settings SET value = 'true' WHERE key = 'bootstrap_claimed'")
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
    // Nobody is signed in: the event says it came from the server itself.
    if let Some(user) = crate::backend::find_user_in(&mut tx, &id)
        .await
        .map_err(|error| error.to_string())?
    {
        crate::journal::Event::new("account.created")
            .about(&user)
            .detail("role", "admin")
            .detail(
                "source",
                if first_only {
                    "installation"
                } else {
                    "command"
                },
            )
            .write(&mut tx)
            .await
            .map_err(database_error)?;
    }
    tx.commit().await.map_err(database_error)?;
    Ok(Some(Created { email, password }))
}

fn database_error(_: crate::postgres::Error) -> String {
    "the identity database refused the change".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, security::verify_password};

    #[test]
    fn parses_email_and_optional_name() {
        let args = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            parse(&args(&["--email", "a@example.org"])).unwrap(),
            ("a@example.org".to_owned(), "Administrator".to_owned())
        );
        assert_eq!(
            parse(&args(&["--name", "Ops", "--email", "a@example.org"]))
                .unwrap()
                .1,
            "Ops"
        );
        assert!(parse(&args(&[])).is_err());
        assert!(parse(&args(&["--email"])).is_err());
        assert!(parse(&args(&["--email", "a@example.org", "--force"])).is_err());
    }

    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn creates_an_admin_who_must_change_the_printed_password() {
        let url = db::test_database().await;
        let pool = db::test_connect(&url).await.expect("test database");
        let created = create(&pool, "Ops@Example.org", "Ops", false)
            .await
            .expect("created")
            .expect("account");
        assert_eq!(created.email, "ops@example.org");
        let (hash, role, must_change, claimed): (String, String, bool, String) =
            crate::postgres::query_as(
                "SELECT u.password_hash, u.role, u.must_change_password, s.value \
                 FROM users u CROSS JOIN settings s \
                 WHERE s.key = 'bootstrap_claimed'",
            )
            .fetch_one(&pool)
            .await
            .expect("account");
        assert!(verify_password(created.password.clone(), hash).await);
        assert_eq!(role, "admin");
        assert!(must_change);
        assert_eq!(claimed, "true");
        assert!(
            create(&pool, "ops@example.org", "Ops", false)
                .await
                .is_err()
        );
        // The first-start administrator is created only on an empty installation.
        assert!(
            create(&pool, "first@example.org", "First", true)
                .await
                .expect("checked")
                .is_none()
        );
    }
}
