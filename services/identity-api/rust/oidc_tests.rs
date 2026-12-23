use super::*;
use crate::config::Config;
use std::sync::Arc;

fn config() -> OidcConfig {
    OidcConfig {
        issuer_url: "https://id.example.com".into(),
        client_id: "client".into(),
        client_secret: random_token(),
        redirect_url: "https://app.example.com/api/auth/oidc/callback".into(),
        provider_name: "Example".into(),
        allowed_domains: vec!["example.com".into()],
        allow_any_domain: false,
        jit_provisioning: false,
        local_login_enabled: true,
        require_verified_email: true,
        bootstrap_admin_email: None,
        end_session_url: None,
    }
}

#[test]
fn return_path_rejects_external_and_ambiguous_urls() {
    assert_eq!(
        safe_return_path(Some("/account?tab=sso")),
        Some("/account?tab=sso".into())
    );
    assert_eq!(safe_return_path(Some("https://evil.example")), None);
    assert_eq!(safe_return_path(Some("//evil.example")), None);
    assert_eq!(safe_return_path(Some("/\\evil.example")), None);
    assert_eq!(safe_return_path(Some("/ok\nSet-Cookie:x")), None);
}

#[test]
fn verified_email_and_exact_domain_are_required() {
    let cfg = config();
    assert!(validate_sso_email("USER@EXAMPLE.COM", Some(true), &cfg).is_ok());
    assert!(validate_sso_email("user@sub.example.com", Some(true), &cfg).is_err());
    assert!(validate_sso_email("user@example.com", Some(false), &cfg).is_err());
    assert!(validate_sso_email("user@example.com", None, &cfg).is_err());
}

#[test]
fn entra_requires_an_exact_tenant_and_never_accepts_explicitly_unverified_email() {
    let mut cfg = config();
    cfg.require_verified_email = false;
    assert!(validate_oidc_config(&cfg).is_err());
    for invalid in ["common", "organizations", "consumers", "not-a-guid"] {
        cfg.issuer_url = format!("https://login.microsoftonline.com/{invalid}/v2.0");
        assert!(validate_oidc_config(&cfg).is_err());
    }
    cfg.issuer_url =
        "https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0".into();
    assert!(validate_oidc_config(&cfg).is_ok());
    assert!(validate_sso_email("user@example.com", None, &cfg).is_ok());
    assert!(validate_sso_email("user@example.com", Some(false), &cfg).is_err());
    assert!(validate_sso_email("user@foreign.example.com", None, &cfg).is_err());
    for suffix in ["/", "?tenant=other", "#fragment"] {
        assert!(entra_tenant(&format!("{}{suffix}", cfg.issuer_url)).is_none());
    }
}

#[test]
fn oidc_endpoints_require_https_outside_loopback_development() {
    assert!(validate_endpoint_url("issuer", "https://id.example.com").is_ok());
    assert!(validate_endpoint_url("issuer", "http://localhost:8080").is_ok());
    assert!(validate_endpoint_url("issuer", "http://127.0.0.1:8080").is_ok());
    assert!(validate_endpoint_url("issuer", "http://id.example.com").is_err());
    assert!(validate_endpoint_url("issuer", "https://user:pass@id.example.com").is_err());
    assert!(validate_endpoint_url("issuer", "https://id.example.com/#fragment").is_err());
}

#[test]
fn administered_settings_reject_unsafe_activation() {
    let mut settings = OidcSettings::from_runtime(&config());
    let secret = random_token();
    assert!(settings.clone().validated(None).is_err());
    settings.allowed_domains.clear();
    assert!(settings.clone().validated(Some(&secret)).is_err());
    settings.allow_any_domain = true;
    settings.local_login_enabled = false;
    assert!(settings.clone().validated(Some(&secret)).is_err());
    settings.bootstrap_admin_email = Some("ADMIN@EXAMPLE.COM".into());
    let runtime = settings
        .validated(Some(&secret))
        .expect("validated settings")
        .1
        .expect("enabled OIDC");
    assert_eq!(
        runtime.bootstrap_admin_email.as_deref(),
        Some("admin@example.com")
    );
    assert_eq!(runtime.client_secret, secret);
}

#[test]
fn disabled_settings_do_not_require_or_serialize_a_secret() {
    let settings = OidcSettings::disabled();
    assert!(
        settings
            .clone()
            .validated(None)
            .expect("disabled")
            .1
            .is_none()
    );
    let response = AdminOidcSettings {
        settings,
        client_secret_configured: true,
        source: "environment",
    };
    let secret = random_token();
    let serialized = serde_json::to_string(&response).expect("serialize response");
    assert!(!serialized.contains(&secret));
    assert!(!serialized.contains("clientSecret\""));
    assert!(serialized.contains("clientSecretConfigured"));
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn existing_local_account_requires_explicit_sso_authorization() {
    let database_url = crate::db::test_database().await;
    let pool = crate::db::test_connect(&database_url)
        .await
        .expect("database");
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let user_id = Uuid::new_v4().to_string();
    crate::postgres::query(
        "INSERT INTO users(id, email, display_name, password_hash, auth_provider, \
         session_version, role, is_active, created_at, updated_at) \
         VALUES ($1, 'alice@example.com', 'Alice', $2, 'local', $3, 'member', TRUE, $4, \
         $5)",
    )
    .bind(&user_id)
    .bind(random_token())
    .bind(random_token())
    .bind(now)
    .bind(now)
    .execute(&pool)
    .await
    .expect("user");
    let oidc_config = config();
    let state = AppState {
        registration: Default::default(),
        pool: pool.clone(),
        config: Arc::new(Config {
            bind: "127.0.0.1:0".parse().expect("bind"),
            database_url,
            allowed_origins: vec![],
            cookie_secure: false,
            session_lifetime_seconds: 3600,
            oidc: Some(oidc_config.clone()),
            oidc_client_secret: Some(oidc_config.client_secret.clone()),
            installation_profile: crate::config::InstallationProfile::Standard,
            installation_profile_explicit: false,
            bootstrap_token: Some(crate::config::TEST_BOOTSTRAP_TOKEN.into()),
            encryption_key: None,
        }),
        oidc: Arc::new(tokio::sync::RwLock::new(Some(Arc::new(
            OidcService::for_test(oidc_config),
        )))),
    };

    let rejected = resolve_identity(
        &state,
        "https://id.example.com",
        "subject-1",
        "alice@example.com",
        "Alice",
    )
    .await
    .expect_err("local account must not be linked silently");
    assert_eq!(rejected.code(), "oidc_link_required");

    crate::postgres::query("UPDATE users SET auth_provider = 'both' WHERE id = $1")
        .bind(&user_id)
        .execute(&pool)
        .await
        .expect("authorize SSO");
    let unverified = resolve_bound_identity(
        &state,
        VerifiedIdentity {
            issuer: "https://id.example.com",
            subject: "unverified-subject",
            email: "alice@example.com",
            display_name: "Alice",
            expected_binding: None,
            email_verified: false,
            link_account: None,
        },
    )
    .await
    .expect_err("an unverified email cannot link even an administratively authorized account");
    assert_eq!(unverified.code(), "oidc_explicit_link_required");
    let linked = resolve_identity(
        &state,
        "https://id.example.com",
        "subject-1",
        "alice@example.com",
        "Alice",
    )
    .await
    .expect("authorized link");
    assert_eq!(linked.id, user_id);
    assert_eq!(
        crate::postgres::query_scalar::<_, i64>("SELECT COUNT(*) FROM oidc_identities")
            .fetch_one(&pool)
            .await
            .expect("identity count"),
        1
    );

    crate::postgres::query("UPDATE users SET auth_provider = 'local' WHERE id = $1")
        .bind(&user_id)
        .execute(&pool)
        .await
        .expect("revoke SSO");
    let revoked = resolve_identity(
        &state,
        "https://id.example.com",
        "subject-1",
        "alice@example.com",
        "Alice",
    )
    .await
    .expect_err("linked identity must respect a later SSO revocation");
    assert_eq!(revoked.code(), "oidc_account_inactive");
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn sso_bootstrap_is_exact_and_jit_users_never_become_admins() {
    let database_url = crate::db::test_database().await;
    let pool = crate::db::test_connect(&database_url)
        .await
        .expect("database");
    let mut oidc_config = config();
    oidc_config.jit_provisioning = true;
    oidc_config.bootstrap_admin_email = Some("admin@example.com".into());
    let state = AppState {
        registration: Default::default(),
        pool: pool.clone(),
        config: Arc::new(Config {
            bind: "127.0.0.1:0".parse().expect("bind"),
            database_url,
            allowed_origins: vec![],
            cookie_secure: false,
            session_lifetime_seconds: 3600,
            oidc: Some(oidc_config.clone()),
            oidc_client_secret: Some(oidc_config.client_secret.clone()),
            installation_profile: crate::config::InstallationProfile::Standard,
            installation_profile_explicit: false,
            bootstrap_token: Some(crate::config::TEST_BOOTSTRAP_TOKEN.into()),
            encryption_key: None,
        }),
        oidc: Arc::new(tokio::sync::RwLock::new(Some(Arc::new(
            OidcService::for_test(oidc_config),
        )))),
    };

    let unverified_admin = resolve_bound_identity(
        &state,
        VerifiedIdentity {
            issuer: "https://id.example.com",
            subject: "unverified-admin",
            email: "admin@example.com",
            display_name: "Administrator",
            expected_binding: None,
            email_verified: false,
            link_account: None,
        },
    )
    .await
    .expect_err("an unverified email cannot bootstrap an administrator");
    assert_eq!(unverified_admin.code(), "oidc_bootstrap_admin_required");

    let premature = resolve_identity(
        &state,
        "https://id.example.com",
        "member-before-admin",
        "member@example.com",
        "Member",
    )
    .await
    .expect_err("bootstrap administrator must authenticate first");
    assert_eq!(premature.code(), "oidc_bootstrap_admin_required");

    let admin = resolve_identity(
        &state,
        "https://id.example.com",
        "admin-subject",
        "admin@example.com",
        "Administrator",
    )
    .await
    .expect("bootstrap administrator");
    assert_eq!(admin.role, "admin");

    let member = resolve_identity(
        &state,
        "https://id.example.com",
        "member-subject",
        "member@example.com",
        "Member",
    )
    .await
    .expect("JIT member");
    assert_eq!(member.role, "member");

    let same_identity = resolve_identity(
        &state,
        "https://id.example.com",
        "admin-subject",
        "renamed@example.com",
        "Renamed",
    )
    .await
    .expect("known immutable identity");
    assert_eq!(same_identity.id, admin.id);
    assert_eq!(same_identity.email, "admin@example.com");
}
