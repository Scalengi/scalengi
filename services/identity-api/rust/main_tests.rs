use super::*;
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use tower::ServiceExt;

async fn test_app() -> Router {
    let database_url = crate::db::test_database().await;
    let config = Config {
        bind: "127.0.0.1:0".parse().expect("test bind"),
        database_url: database_url.clone(),
        allowed_origins: vec!["http://localhost:3000".into()],
        cookie_secure: false,
        session_lifetime_seconds: 3600,
        oidc: None,
        oidc_client_secret: None,
        installation_profile: config::InstallationProfile::Standard,
        installation_profile_explicit: false,
        bootstrap_token: Some(crate::config::TEST_BOOTSTRAP_TOKEN.into()),
        encryption_key: second_factor::Key::parse(second_factor::TEST_KEY),
    };
    let pool = db::test_connect(&database_url)
        .await
        .expect("test database");
    app(AppState {
        pool,
        config: Arc::new(config),
        oidc: Arc::new(RwLock::new(None)),
        registration: Default::default(),
    })
    .await
    .expect("test app")
}

async fn oidc_state() -> AppState {
    let database_url = crate::db::test_database().await;
    let oidc_config = config::OidcConfig {
        issuer_url: "https://id.example.com".into(),
        client_id: "scalengi-test".into(),
        client_secret: security::random_token(),
        redirect_url: "http://localhost/api/auth/oidc/callback".into(),
        provider_name: "Test IdP".into(),
        allowed_domains: vec!["example.com".into()],
        allow_any_domain: false,
        jit_provisioning: false,
        local_login_enabled: true,
        require_verified_email: true,
        bootstrap_admin_email: None,
        end_session_url: None,
    };
    let service = oidc::OidcService::for_test(oidc_config.clone());
    let config = Config {
        bind: "127.0.0.1:0".parse().expect("test bind"),
        database_url: database_url.clone(),
        allowed_origins: vec!["http://localhost:3000".into()],
        cookie_secure: false,
        session_lifetime_seconds: 3600,
        oidc: Some(oidc_config),
        oidc_client_secret: Some(security::random_token()),
        installation_profile: config::InstallationProfile::Standard,
        installation_profile_explicit: false,
        bootstrap_token: Some(crate::config::TEST_BOOTSTRAP_TOKEN.into()),
        encryption_key: second_factor::Key::parse(second_factor::TEST_KEY),
    };
    let pool = db::test_connect(&database_url)
        .await
        .expect("test database");
    AppState {
        pool,
        config: Arc::new(config),
        oidc: Arc::new(RwLock::new(Some(Arc::new(service)))),
        registration: Default::default(),
    }
}

async fn test_app_with_oidc() -> Router {
    app(oidc_state().await).await.expect("test OIDC app")
}

fn json_request(method: &str, uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header("origin", "http://localhost:3000")
        .body(Body::from(body.to_string()))
        .expect("request")
}

fn strong_test_password() -> String {
    format!("Aa1!{}", security::random_token())
}

struct TestSession {
    cookie: String,
    csrf: String,
    user_id: String,
}

async fn response_json(response: axum::response::Response) -> serde_json::Value {
    serde_json::from_slice(
        &response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes(),
    )
    .expect("json")
}

async fn authenticated_session(response: axum::response::Response) -> TestSession {
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = response
        .headers()
        .get("set-cookie")
        .expect("session cookie")
        .to_str()
        .expect("cookie text")
        .split(';')
        .next()
        .expect("cookie value")
        .to_owned();
    let body = response_json(response).await;
    TestSession {
        cookie,
        csrf: body["csrfToken"].as_str().expect("csrf").to_owned(),
        user_id: body["user"]["id"].as_str().expect("user id").to_owned(),
    }
}

async fn register_user(
    router: &Router,
    display_name: &str,
    email: &str,
    password: &str,
) -> TestSession {
    let response = router
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/auth/register",
            serde_json::json!({
                "displayName": display_name,
                "email": email,
                "password": password,
                "setupToken": config::TEST_BOOTSTRAP_TOKEN
            }),
        ))
        .await
        .expect("registration response");
    authenticated_session(response).await
}

fn registration(email: &str, setup_token: Option<&str>) -> Request<Body> {
    json_request(
        "POST",
        "/api/auth/register",
        serde_json::json!({
            "displayName": "Candidate",
            "email": email,
            "password": strong_test_password(),
            "setupToken": setup_token
        }),
    )
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn first_account_requires_the_installation_token_and_consumes_it() {
    let router = test_app().await;
    for token in [None, Some("incorrect-installation-token")] {
        let refused = router
            .clone()
            .oneshot(registration("anonymous@example.com", token))
            .await
            .expect("refused response");
        assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    }
    let claimed = router
        .clone()
        .oneshot(registration(
            "admin@example.com",
            Some(config::TEST_BOOTSTRAP_TOKEN),
        ))
        .await
        .expect("claim response");
    assert_eq!(response_json(claimed).await["user"]["role"], "admin");
    let replay = router
        .oneshot(registration(
            "second@example.com",
            Some(config::TEST_BOOTSTRAP_TOKEN),
        ))
        .await
        .expect("replay response");
    assert_eq!(replay.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn unconfigured_installation_token_keeps_the_first_account_closed() {
    let mut state = oidc_state().await;
    let mut config = Config::clone(&state.config);
    config.bootstrap_token = None;
    state.config = Arc::new(config);
    let refused = app(state)
        .await
        .expect("test app")
        .oneshot(registration(
            "admin@example.com",
            Some(config::TEST_BOOTSTRAP_TOKEN),
        ))
        .await
        .expect("refused response");
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn refused_registration_is_decided_before_the_password_hash() {
    let state = oidc_state().await;
    let slot = state.registration.clone();
    let pool = state.pool.clone();
    let router = app(state).await.expect("test app");
    let _busy = slot.try_acquire().expect("registration slot");

    // Refused requests answer 403 even though no hash could be computed.
    let unauthorized = router
        .clone()
        .oneshot(registration("anonymous@example.com", None))
        .await
        .expect("bootstrap refusal");
    assert_eq!(unauthorized.status(), StatusCode::FORBIDDEN);
    crate::postgres::query("UPDATE settings SET value = 'true' WHERE key = 'bootstrap_claimed'")
        .execute(&pool)
        .await
        .expect("claim bootstrap");
    let closed = router
        .clone()
        .oneshot(registration("closed@example.com", None))
        .await
        .expect("closed refusal");
    assert_eq!(closed.status(), StatusCode::FORBIDDEN);

    // An admissible request is bounded by the slot instead of queueing on password workers.
    crate::postgres::query("UPDATE settings SET value = 'true' WHERE key = 'registration_enabled'")
        .execute(&pool)
        .await
        .expect("open registration");
    let busy = router
        .oneshot(registration("busy@example.com", None))
        .await
        .expect("busy response");
    assert_eq!(busy.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn first_account_is_admin_and_registration_closes() {
    let router = test_app().await;
    let admin_password = strong_test_password();
    let response = router
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/auth/register",
            serde_json::json!({
                "displayName": "Admin Test",
                "email": "admin@example.com",
                "password": admin_password,
                "setupToken": config::TEST_BOOTSTRAP_TOKEN
            }),
        ))
        .await
        .expect("registration response");
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = response
        .headers()
        .get("set-cookie")
        .expect("session cookie")
        .to_str()
        .expect("cookie text")
        .to_owned();
    assert!(cookie.contains("HttpOnly"));
    assert!(cookie.contains("SameSite=Lax"));
    assert!(cookie.contains("Path=/"));
    let body: serde_json::Value = serde_json::from_slice(
        &response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes(),
    )
    .expect("json");
    assert_eq!(body["user"]["role"], "admin");
    let csrf = body["csrfToken"].as_str().expect("csrf");
    let user_id = body["user"]["id"].as_str().expect("user id");

    let second = router
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/auth/register",
            serde_json::json!({
                "displayName": "Second User",
                "email": "second@example.com",
                "password": strong_test_password()
            }),
        ))
        .await
        .expect("second registration response");
    assert_eq!(second.status(), StatusCode::FORBIDDEN);

    let self_deactivation = router
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/admin/users/{user_id}"))
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", cookie.split(';').next().expect("cookie value"))
                .header("x-csrf-token", csrf)
                .body(Body::from(r#"{"isActive":false}"#))
                .expect("request"),
        )
        .await
        .expect("self deactivation response");
    assert_eq!(self_deactivation.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn oidc_start_uses_pkce_and_callback_state_is_single_use() {
    let router = test_app_with_oidc().await;
    let start = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/auth/oidc/start?returnTo=%2Faccount")
                .body(Body::empty())
                .expect("start request"),
        )
        .await
        .expect("start response");
    assert_eq!(start.status(), StatusCode::SEE_OTHER);
    let location = start
        .headers()
        .get("location")
        .expect("authorization location")
        .to_str()
        .expect("location text")
        .to_owned();
    assert!(location.contains("code_challenge="));
    assert!(location.contains("code_challenge_method=S256"));
    assert!(location.contains("nonce="));
    let cookie = start
        .headers()
        .get("set-cookie")
        .expect("flow session cookie")
        .to_str()
        .expect("cookie text")
        .split(';')
        .next()
        .expect("cookie value")
        .to_owned();
    let state = location
        .split('&')
        .find_map(|part| part.strip_prefix("state="))
        .expect("state")
        .to_owned();

    let mismatched = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/auth/oidc/callback?code=fake&state=attacker")
                .header("cookie", &cookie)
                .body(Body::empty())
                .expect("callback request"),
        )
        .await
        .expect("callback response");
    assert_eq!(mismatched.status(), StatusCode::SEE_OTHER);
    assert!(
        mismatched
            .headers()
            .get("location")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("ssoError=oidc_state_invalid"))
    );

    let replay = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/auth/oidc/callback?code=fake&state={state}"))
                .header("cookie", &cookie)
                .body(Body::empty())
                .expect("replay request"),
        )
        .await
        .expect("replay response");
    assert_eq!(replay.status(), StatusCode::SEE_OTHER);
    assert!(
        replay
            .headers()
            .get("location")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("ssoError=oidc_flow_missing"))
    );

    let registration = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/auth/register")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &cookie)
                .body(Body::from(
                    serde_json::json!({
                        "displayName": "Session Rotation",
                        "email": "rotation@example.com",
                        "password": strong_test_password(),
                        "setupToken": config::TEST_BOOTSTRAP_TOKEN
                    })
                    .to_string(),
                ))
                .expect("registration request"),
        )
        .await
        .expect("registration response");
    assert_eq!(registration.status(), StatusCode::OK);
    let rotated_cookie = registration
        .headers()
        .get("set-cookie")
        .expect("rotated session cookie")
        .to_str()
        .expect("cookie text");
    assert_ne!(
        rotated_cookie.split(';').next(),
        Some(cookie.as_str()),
        "authentication must rotate the pre-authentication session id"
    );
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn origin_and_csrf_checks_cannot_be_bypassed_with_forwarded_headers() {
    let router = test_app().await;
    let forged_registration = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/auth/register")
                .header("content-type", "application/json")
                .header("origin", "https://attacker.example")
                .header("x-forwarded-host", "attacker.example")
                .body(Body::from(
                    serde_json::json!({
                        "displayName": "Attacker",
                        "email": "attacker@example.com",
                        "password": strong_test_password()
                    })
                    .to_string(),
                ))
                .expect("forged request"),
        )
        .await
        .expect("forged response");
    assert_eq!(forged_registration.status(), StatusCode::FORBIDDEN);

    let admin_password = strong_test_password();
    let admin = register_user(&router, "Admin Test", "admin@example.com", &admin_password).await;
    let without_csrf = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/auth/me")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .body(Body::from(r#"{"displayName":"Updated Admin"}"#))
                .expect("missing CSRF request"),
        )
        .await
        .expect("missing CSRF response");
    assert_eq!(without_csrf.status(), StatusCode::FORBIDDEN);

    let forged_origin = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/auth/me")
                .header("content-type", "application/json")
                .header("origin", "https://attacker.example")
                .header("x-forwarded-host", "attacker.example")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .body(Body::from(r#"{"displayName":"Updated Admin"}"#))
                .expect("forged origin request"),
        )
        .await
        .expect("forged origin response");
    assert_eq!(forged_origin.status(), StatusCode::FORBIDDEN);

    let accepted = router
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/auth/me")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .body(Body::from(r#"{"displayName":"Updated Admin"}"#))
                .expect("valid request"),
        )
        .await
        .expect("valid response");
    assert_eq!(accepted.status(), StatusCode::OK);
    assert_eq!(accepted.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        accepted.headers()[header::X_CONTENT_TYPE_OPTIONS],
        "nosniff"
    );
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn admin_changes_are_role_protected_and_invalidate_existing_sessions() {
    let router = test_app().await;
    let admin_password = strong_test_password();
    let member_password = strong_test_password();
    let admin = register_user(&router, "Admin Test", "admin@example.com", &admin_password).await;
    let created = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/admin/users")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .body(Body::from(
                    serde_json::json!({
                        "displayName": "Member Test",
                        "email": "member@example.com",
                        "password": member_password.clone(),
                        "role": "member",
                        "authProvider": "local"
                    })
                    .to_string(),
                ))
                .expect("create member request"),
        )
        .await
        .expect("create member response");
    assert_eq!(created.status(), StatusCode::CREATED);
    let member_id = response_json(created).await["id"]
        .as_str()
        .expect("member id")
        .to_owned();

    let member = authenticated_session(
        router
            .clone()
            .oneshot(json_request(
                "POST",
                "/api/auth/login",
                serde_json::json!({
                    "email": "member@example.com",
                    "password": member_password
                }),
            ))
            .await
            .expect("member login response"),
    )
    .await;
    assert_eq!(member.user_id, member_id);

    let forbidden = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/admin/users")
                .header("cookie", &member.cookie)
                .body(Body::empty())
                .expect("member admin request"),
        )
        .await
        .expect("member admin response");
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);

    let deactivated = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/admin/users/{member_id}"))
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .body(Body::from(r#"{"isActive":false}"#))
                .expect("deactivate member request"),
        )
        .await
        .expect("deactivate member response");
    assert_eq!(deactivated.status(), StatusCode::OK);

    let stale_session = router
        .oneshot(
            Request::builder()
                .uri("/api/auth/me")
                .header("cookie", &member.cookie)
                .body(Body::empty())
                .expect("stale session request"),
        )
        .await
        .expect("stale session response");
    assert_eq!(stale_session.status(), StatusCode::UNAUTHORIZED);
}

fn signed_request(
    session: &TestSession,
    method: &str,
    uri: &str,
    body: serde_json::Value,
) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header("origin", "http://localhost:3000")
        .header("cookie", &session.cookie)
        .header("x-csrf-token", &session.csrf)
        .body(Body::from(body.to_string()))
        .expect("signed request")
}

/// From a held session, wrong current passwords count toward the
/// account lock and the fifth one ends the session.
#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn wrong_current_passwords_end_the_session_after_five() {
    let state = oidc_state().await;
    let pool = state.pool.clone();
    let router = app(state).await.expect("test app");
    let password = strong_test_password();
    let session = register_user(&router, "Owner", "owner@example.com", &password).await;
    let attempt = || {
        signed_request(
            &session,
            "POST",
            "/api/auth/password",
            serde_json::json!({"currentPassword":strong_test_password(),"newPassword":strong_test_password()}),
        )
    };
    for _ in 0..4 {
        let refused = router.clone().oneshot(attempt()).await.expect("guess");
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
    }
    let ended = router
        .clone()
        .oneshot(attempt())
        .await
        .expect("fifth guess");
    assert_eq!(ended.status(), StatusCode::UNAUTHORIZED);
    let me = router
        .clone()
        .oneshot(signed_request(
            &session,
            "GET",
            "/api/auth/me",
            serde_json::json!({}),
        ))
        .await
        .expect("me");
    assert_eq!(me.status(), StatusCode::UNAUTHORIZED);
    let failures: i64 =
        crate::postgres::query_scalar("SELECT failed_login_attempts FROM users WHERE id = $1")
            .bind(&session.user_id)
            .fetch_one(&pool)
            .await
            .expect("failures");
    assert_eq!(failures, 5);
}

/// A password the administrator sets is changed at the
/// next sign-in, by a different one; single sign-on alone keeps no password hash.
#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn administrator_passwords_must_be_changed_and_sso_keeps_no_hash() {
    let state = oidc_state().await;
    let pool = state.pool.clone();
    let router = app(state).await.expect("test OIDC app");
    let admin_password = strong_test_password();
    let admin = register_user(&router, "Admin", "admin@example.com", &admin_password).await;
    let me = router
        .clone()
        .oneshot(signed_request(
            &admin,
            "GET",
            "/api/auth/me",
            serde_json::json!({}),
        ))
        .await
        .expect("me");
    assert_eq!(response_json(me).await["user"]["mustChangePassword"], false);
    let given = strong_test_password();
    let created = router
        .clone()
        .oneshot(signed_request(
            &admin,
            "POST",
            "/api/admin/users",
            serde_json::json!({"displayName":"Member","email":"member@example.com","password":given.clone(),"role":"member","authProvider":"local"}),
        ))
        .await
        .expect("create");
    assert_eq!(created.status(), StatusCode::CREATED);
    let created = response_json(created).await;
    assert_eq!(created["mustChangePassword"], true);
    let member_id = created["id"].as_str().expect("id").to_owned();
    let login = |password: String| {
        json_request(
            "POST",
            "/api/auth/login",
            serde_json::json!({"email":"member@example.com","password":password}),
        )
    };
    let signed_in = router
        .clone()
        .oneshot(login(given.clone()))
        .await
        .expect("login");
    assert_eq!(signed_in.status(), StatusCode::OK);
    let cookie = signed_in
        .headers()
        .get("set-cookie")
        .expect("cookie")
        .to_str()
        .expect("text")
        .split(';')
        .next()
        .expect("value")
        .to_owned();
    let body = response_json(signed_in).await;
    assert_eq!(body["user"]["mustChangePassword"], true);
    let member = TestSession {
        cookie,
        csrf: body["csrfToken"].as_str().expect("csrf").to_owned(),
        user_id: member_id.clone(),
    };
    let same = router
        .clone()
        .oneshot(signed_request(
            &member,
            "POST",
            "/api/auth/password",
            serde_json::json!({"currentPassword":given.clone(),"newPassword":given.clone()}),
        ))
        .await
        .expect("same password");
    assert_eq!(same.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        response_json(same).await["error"]["code"],
        "password_unchanged"
    );
    let own = strong_test_password();
    let changed = router
        .clone()
        .oneshot(signed_request(
            &member,
            "POST",
            "/api/auth/password",
            serde_json::json!({"currentPassword":given,"newPassword":own.clone()}),
        ))
        .await
        .expect("change");
    assert_eq!(changed.status(), StatusCode::OK);
    assert_eq!(
        response_json(changed).await["user"]["mustChangePassword"],
        false
    );
    // A reset by the administrator asks for a change again.
    let reset = strong_test_password();
    let updated = router
        .clone()
        .oneshot(signed_request(
            &admin,
            "PATCH",
            &format!("/api/admin/users/{member_id}"),
            serde_json::json!({"password":reset.clone()}),
        ))
        .await
        .expect("reset");
    assert_eq!(response_json(updated).await["mustChangePassword"], true);
    let again = router
        .clone()
        .oneshot(login(reset))
        .await
        .expect("login again");
    assert_eq!(
        response_json(again).await["user"]["mustChangePassword"],
        true
    );
    // Single sign-on only: no hash and nothing to change.
    let sso = router
        .clone()
        .oneshot(signed_request(
            &admin,
            "PATCH",
            &format!("/api/admin/users/{member_id}"),
            serde_json::json!({"authProvider":"oidc"}),
        ))
        .await
        .expect("sso");
    assert_eq!(response_json(sso).await["mustChangePassword"], false);
    let hash: String =
        crate::postgres::query_scalar("SELECT password_hash FROM users WHERE id = $1")
            .bind(&member_id)
            .fetch_one(&pool)
            .await
            .expect("hash");
    assert!(hash.is_empty());
    // The weak password and the address inside it are told apart.
    let weak = router
        .clone()
        .oneshot(signed_request(
            &admin,
            "PATCH",
            &format!("/api/admin/users/{member_id}"),
            serde_json::json!({"authProvider":"local","password":"Member-example-2026!"}),
        ))
        .await
        .expect("weak");
    assert_eq!(
        response_json(weak).await["error"]["code"],
        "password_contains_email"
    );
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn sso_administration_is_admin_csrf_protected_and_never_accepts_secrets() {
    let router = test_app().await;
    let unauthenticated = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/admin/settings/oidc")
                .body(Body::empty())
                .expect("unauthenticated request"),
        )
        .await
        .expect("unauthenticated response");
    assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);

    let admin = register_user(
        &router,
        "SSO Admin",
        "sso-admin@example.com",
        &strong_test_password(),
    )
    .await;
    let settings = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/admin/settings/oidc")
                .header("cookie", &admin.cookie)
                .body(Body::empty())
                .expect("settings request"),
        )
        .await
        .expect("settings response");
    assert_eq!(settings.status(), StatusCode::OK);
    let settings_body = response_json(settings).await;
    assert_eq!(settings_body["clientSecretConfigured"], false);
    assert!(settings_body.get("clientSecret").is_none());

    let disabled_configuration = serde_json::json!({
        "enabled": false,
        "providerName": "Enterprise SSO",
        "issuerUrl": "",
        "clientId": "",
        "redirectUrl": "",
        "allowedDomains": [],
        "allowAnyDomain": false,
        "jitProvisioning": false,
        "localLoginEnabled": true,
        "requireVerifiedEmail": true,
        "bootstrapAdminEmail": null,
        "endSessionUrl": null
    });
    let missing_csrf = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/admin/settings/oidc")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .body(Body::from(disabled_configuration.to_string()))
                .expect("missing CSRF request"),
        )
        .await
        .expect("missing CSRF response");
    assert_eq!(missing_csrf.status(), StatusCode::FORBIDDEN);

    let mut injected_secret = disabled_configuration.clone();
    injected_secret["clientSecret"] = serde_json::Value::String(security::random_token());
    let rejected_secret = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/admin/settings/oidc")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .body(Body::from(injected_secret.to_string()))
                .expect("secret injection request"),
        )
        .await
        .expect("secret injection response");
    assert_eq!(rejected_secret.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let saved = router
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/admin/settings/oidc")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .body(Body::from(disabled_configuration.to_string()))
                .expect("valid SSO settings request"),
        )
        .await
        .expect("valid SSO settings response");
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(response_json(saved).await["source"], "administration");
}
#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn sessions_survive_instance_replacement_and_password_rotation_revokes_other_sessions() {
    let url = db::test_database().await;
    let pool = db::test_connect(&url).await.expect("schema");
    let config = Config {
        bind: "127.0.0.1:0".parse().unwrap(),
        database_url: url.clone(),
        allowed_origins: vec!["http://localhost:3000".into()],
        cookie_secure: false,
        session_lifetime_seconds: 3600,
        oidc: None,
        oidc_client_secret: None,
        installation_profile: config::InstallationProfile::Standard,
        installation_profile_explicit: false,
        bootstrap_token: Some(crate::config::TEST_BOOTSTRAP_TOKEN.into()),
        encryption_key: second_factor::Key::parse(second_factor::TEST_KEY),
    };
    let first = app(AppState {
        pool: pool.clone(),
        config: Arc::new(config.clone()),
        oidc: Arc::new(RwLock::new(None)),
        registration: Default::default(),
    })
    .await
    .unwrap();
    let password = strong_test_password();
    let registered = register_user(&first, "Admin", "admin@example.com", &password).await;
    let second_pool = crate::postgres::PgPool::connect(&url).await.unwrap();
    let second = app(AppState {
        pool: second_pool,
        config: Arc::new(config),
        oidc: Arc::new(RwLock::new(None)),
        registration: Default::default(),
    })
    .await
    .unwrap();
    drop(first);
    let me = || {
        Request::builder()
            .uri("/api/auth/me")
            .header("cookie", &registered.cookie)
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        second.clone().oneshot(me()).await.unwrap().status(),
        StatusCode::OK
    );
    let login = second
        .clone()
        .oneshot(json_request(
            "POST",
            "/api/auth/login",
            serde_json::json!({"email":"ADMIN@example.com", "password":password}),
        ))
        .await
        .unwrap();
    let current = authenticated_session(login).await;
    let new_password = strong_test_password();
    let response = second
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/auth/password")
                .header("origin", "http://localhost:3000")
                .header("content-type", "application/json")
                .header("cookie", &current.cookie)
                .header("x-csrf-token", &current.csrf)
                .body(Body::from(
                    serde_json::json!({"currentPassword":password, "newPassword":new_password})
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let rotated = authenticated_session(response).await;
    assert_eq!(
        second.clone().oneshot(me()).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    let logout = second
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/auth/logout")
                .header("origin", "http://localhost:3000")
                .header("cookie", &rotated.cookie)
                .header("x-csrf-token", &rotated.csrf)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        second
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/auth/me")
                    .header("cookie", &rotated.cookie)
                    .body(Body::empty())
                    .unwrap()
            )
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let fresh = authenticated_session(
        second
            .clone()
            .oneshot(json_request(
                "POST",
                "/api/auth/login",
                serde_json::json!({"email":"admin@example.com","password":new_password}),
            ))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(
        second
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/auth/me")
                    .header("cookie", &fresh.cookie)
                    .body(Body::empty())
                    .unwrap()
            )
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    crate::postgres::query("UPDATE tower_sessions SET expiry_date = now() - interval '1 second'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        second
            .oneshot(
                Request::builder()
                    .uri("/api/auth/me")
                    .header("cookie", &fresh.cookie)
                    .body(Body::empty())
                    .unwrap()
            )
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[test]
fn contract_public_identity_projection_excludes_secrets() {
    let user = models::UserRecord {
        id: uuid::Uuid::new_v4().to_string(),
        email: "user@example.com".into(),
        display_name: "User".into(),
        password_hash: "private_hash".into(),
        session_version: "private_version".into(),
        role: "member".into(),
        auth_provider: "local".into(),
        is_active: true,
        failed_login_attempts: 0,
        locked_until: None,
        last_login_at: None,
        created_at: 1,
        must_change_password: false,
    };
    let value = serde_json::to_value(models::PublicUser::from(user)).unwrap();
    let keys = value
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(
        keys,
        [
            "id",
            "email",
            "displayName",
            "role",
            "authProvider",
            "isActive",
            "lastLoginAt",
            "createdAt",
            "mustChangePassword"
        ]
        .into_iter()
        .collect()
    );
    assert!(!value.to_string().contains("private"));
}
#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn oidc_configuration_refreshes_between_instances_and_invalid_storage_fails_closed() {
    let state = oidc_state().await;
    let other = AppState {
        pool: crate::postgres::PgPool::connect(&state.config.database_url)
            .await
            .unwrap(),
        config: state.config.clone(),
        oidc: Arc::new(RwLock::new(state.oidc.read().await.clone())),
        registration: Default::default(),
    };
    let first = app(state.clone()).await.unwrap();
    let second = app(other).await.unwrap();
    let admin = register_user(
        &first,
        "Admin",
        "admin@example.com",
        &strong_test_password(),
    )
    .await;
    let before = second
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/auth/oidc/config")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response_json(before).await["enabled"], true);
    let settings = serde_json::json!({"enabled":false,"providerName":"SSO","issuerUrl":"","clientId":"","redirectUrl":"","allowedDomains":[],"allowAnyDomain":false,"jitProvisioning":false,"localLoginEnabled":true,"requireVerifiedEmail":true,"bootstrapAdminEmail":null,"endSessionUrl":null});
    let response = first
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/admin/settings/oidc")
                .header("cookie", &admin.cookie)
                .header("x-csrf-token", &admin.csrf)
                .header("origin", "http://localhost:3000")
                .header("content-type", "application/json")
                .body(Body::from(settings.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let after = second
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/auth/oidc/config")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response_json(after).await["enabled"], false);
    crate::postgres::query(
        "UPDATE settings SET value = 'invalid_config' WHERE key = 'oidc_configuration'",
    )
    .execute(&state.pool)
    .await
    .unwrap();
    for router in [first, second] {
        assert_eq!(router.oneshot(json_request("POST","/api/auth/login",serde_json::json!({"email":"admin@example.com","password":strong_test_password()}))).await.unwrap().status(),StatusCode::SERVICE_UNAVAILABLE);
    }
}

#[path = "journal_tests.rs"]
mod journal_tests;

#[path = "accounts_tests.rs"]
mod accounts_tests;
#[path = "devices_tests.rs"]
mod devices_tests;

#[path = "second_factor_http_tests.rs"]
mod second_factor_http_tests;
