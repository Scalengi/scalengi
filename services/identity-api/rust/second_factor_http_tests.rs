//! The second factor (backlog #69 and #87) through the HTTP service.
use super::*;
use crate::second_factor::tests::code_now;
use serde_json::{Value, json};

struct Instance {
    router: Router,
    pool: crate::postgres::PgPool,
}

impl Instance {
    async fn new() -> Self {
        Self::from(oidc_state().await).await
    }

    async fn from(state: AppState) -> Self {
        let pool = state.pool.clone();
        Self {
            router: app(state).await.expect("test app"),
            pool,
        }
    }

    async fn send(&self, request: Request<Body>) -> (StatusCode, Value) {
        let response = self
            .router
            .clone()
            .oneshot(request)
            .await
            .expect("response");
        let status = response.status();
        let body = response.into_body().collect().await.expect("body");
        (
            status,
            serde_json::from_slice(&body.to_bytes()).unwrap_or_default(),
        )
    }

    async fn call(
        &self,
        session: &TestSession,
        method: &str,
        path: &str,
        body: Value,
    ) -> (StatusCode, Value) {
        self.send(signed_request(session, method, path, body)).await
    }

    fn sign_in(email: &str, password: &str, code: Option<&str>) -> Request<Body> {
        let mut body = json!({"email": email, "password": password});
        if let Some(code) = code {
            body["code"] = code.into();
        }
        json_request("POST", "/api/auth/login", body)
    }

    async fn session(&self, email: &str, password: &str, code: Option<&str>) -> TestSession {
        let request = Self::sign_in(email, password, code);
        authenticated_session(self.router.clone().oneshot(request).await.expect("sign-in")).await
    }

    /// Lets the codes of this minute work again.
    async fn forget_steps(&self) {
        crate::postgres::query("UPDATE second_factors SET last_step = 0")
            .execute(&self.pool)
            .await
            .expect("steps");
    }

    async fn enrol(&self, session: &TestSession, password: &str) -> (String, Vec<String>) {
        let (status, started) = self
            .call(
                session,
                "POST",
                "/api/auth/second-factor/start",
                json!({"currentPassword": password}),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{started}");
        let secret = started["secret"].as_str().expect("secret").to_owned();
        let (status, confirmed) = self
            .call(
                session,
                "POST",
                "/api/auth/second-factor/confirm",
                json!({"code": code_now(&secret, 0)}),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{confirmed}");
        let codes = confirmed["recoveryCodes"]
            .as_array()
            .expect("codes")
            .iter()
            .filter_map(|code| code.as_str().map(str::to_owned))
            .collect::<Vec<_>>();
        assert_eq!(codes.len(), 10);
        self.forget_steps().await;
        (secret, codes)
    }

    async fn events(&self) -> Vec<(String, Option<String>)> {
        crate::postgres::query_as("SELECT action, reason FROM security_events ORDER BY id")
            .fetch_all(&self.pool)
            .await
            .expect("events")
    }

    async fn recorded(&self, action: &str, reason: Option<&str>) -> usize {
        self.events()
            .await
            .iter()
            .filter(|(found, why)| found == action && why.as_deref() == reason)
            .count()
    }

    async fn member(&self, admin: &TestSession, email: &str) -> (TestSession, String) {
        let password = strong_test_password();
        let (status, created) = self
            .call(
                admin,
                "POST",
                "/api/admin/users",
                json!({"displayName": "Member", "email": email, "password": password,
                       "role": "member", "authProvider": "local"}),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{created}");
        crate::postgres::query("UPDATE users SET must_change_password = FALSE")
            .execute(&self.pool)
            .await
            .expect("password kept");
        (self.session(email, &password, None).await, password)
    }
}

fn code_of(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
}

const START: &str = "/api/auth/second-factor/start";
const DISABLE: &str = "/api/auth/second-factor/disable";
const SETTING: &str = "/api/admin/settings/second-factor";

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn the_right_password_with_a_wrong_code_signs_nobody_in() {
    let instance = Instance::new().await;
    let password = strong_test_password();
    let admin = register_user(&instance.router, "Ada", "ada@example.com", &password).await;
    let sign_in = |code: Option<&str>| Instance::sign_in("ada@example.com", &password, code);

    // A secret shown and never confirmed changes nothing at sign-in.
    let wrong = strong_test_password();
    let (status, body) = instance
        .call(&admin, "POST", START, json!({"currentPassword": wrong}))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code_of(&body), "invalid_current_password");
    let (status, started) = instance
        .call(&admin, "POST", START, json!({"currentPassword": password}))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        started["uri"]
            .as_str()
            .is_some_and(|uri| uri.starts_with("otpauth://totp/Scalengi:ada@example.com?"))
    );
    assert_eq!(instance.send(sign_in(None)).await.0, StatusCode::OK);
    let (status, _) = instance
        .call(
            &admin,
            "POST",
            "/api/auth/second-factor/confirm",
            json!({"code": "000000x"}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (secret, recovery) = instance.enrol(&admin, &password).await;
    // Neither the secret nor a recovery code is readable in the database.
    let stored: String = crate::postgres::query_scalar(
        "SELECT (SELECT string_agg(f::text, '') FROM second_factors f) || \
         (SELECT string_agg(r::text, '') FROM recovery_codes r)",
    )
    .fetch_one(&instance.pool)
    .await
    .expect("stored");
    assert!(!stored.contains(&secret.replace(' ', "")));
    assert!(!stored.contains(&recovery[0].replace('-', "")));

    // The password alone says what is missing, without a cookie, and is not a failure.
    let response = instance
        .router
        .clone()
        .oneshot(sign_in(None))
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(response.headers().get("set-cookie").is_none());
    assert_eq!(
        code_of(&response_json(response).await),
        "second_factor_required"
    );
    // A wrong password does not say that a second factor exists.
    let request = Instance::sign_in("ada@example.com", &wrong, Some("000000"));
    let (status, body) = instance.send(request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(code_of(&body), "invalid_credentials");
    // The right password with a wrong code.
    let response = instance
        .router
        .clone()
        .oneshot(sign_in(Some("ABCD-EFGH")))
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(response.headers().get("set-cookie").is_none());
    assert_eq!(
        code_of(&response_json(response).await),
        "second_factor_invalid"
    );
    assert_eq!(
        instance.recorded("signin.failed", Some("wrong_code")).await,
        1
    );

    // The right code works once.
    let code = code_now(&secret, 0);
    assert_eq!(instance.send(sign_in(Some(&code))).await.0, StatusCode::OK);
    assert_eq!(
        instance.send(sign_in(Some(&code))).await.0,
        StatusCode::UNAUTHORIZED
    );
    // So does a recovery code, typed any way.
    let typed = recovery[0].to_lowercase().replace('-', " ");
    assert_eq!(instance.send(sign_in(Some(&typed))).await.0, StatusCode::OK);
    assert_eq!(
        instance.send(sign_in(Some(&typed))).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        instance.recorded("second_factor.recovery_used", None).await,
        1
    );
    let (_, status) = instance
        .call(&admin, "GET", "/api/auth/second-factor", json!({}))
        .await;
    assert_eq!(status["enabled"], true);
    assert_eq!(status["recoveryCodesLeft"], 9);

    // Refused codes lock codes, not recovery codes.
    crate::postgres::query("UPDATE second_factors SET failed_attempts = 4")
        .execute(&instance.pool)
        .await
        .expect("failures");
    let (_, body) = instance.send(sign_in(Some("nope"))).await;
    assert_eq!(code_of(&body), "second_factor_invalid");
    instance.forget_steps().await;
    let (_, body) = instance.send(sign_in(Some(&code_now(&secret, 0)))).await;
    assert_eq!(code_of(&body), "second_factor_locked");
    assert_eq!(
        instance
            .recorded("account.locked", Some("too_many_wrong_codes"))
            .await,
        1
    );
    let recovered = instance.send(sign_in(Some(&recovery[1]))).await;
    assert_eq!(recovered.0, StatusCode::OK);
    // And a recovery code lifts the lock.
    let code = code_now(&secret, 0);
    assert_eq!(instance.send(sign_in(Some(&code))).await.0, StatusCode::OK);
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn the_owner_changes_device_renews_codes_and_turns_it_off() {
    let instance = Instance::new().await;
    let password = strong_test_password();
    let admin = register_user(&instance.router, "Ada", "ada@example.com", &password).await;
    let (first, old_codes) = instance.enrol(&admin, &password).await;
    let confirmation = |code: &str| json!({"currentPassword": password, "code": code});

    // The password is not enough any more, for any of the three.
    for path in [START, DISABLE, "/api/auth/second-factor/recovery-codes"] {
        let (status, body) = instance
            .call(&admin, "POST", path, json!({"currentPassword": password}))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(code_of(&body), "second_factor_required", "{path}");
        let (status, body) = instance
            .call(&admin, "POST", path, confirmation("nope"))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(code_of(&body), "second_factor_invalid", "{path}");
    }
    assert_eq!(
        instance
            .recorded("second_factor.refused", Some("wrong_code"))
            .await,
        3
    );

    // A new device: the former one works until the new one is confirmed.
    let (status, started) = instance
        .call(&admin, "POST", START, confirmation(&code_now(&first, 0)))
        .await;
    assert_eq!(status, StatusCode::OK, "{started}");
    instance.forget_steps().await;
    instance
        .session("ada@example.com", &password, Some(&code_now(&first, 0)))
        .await;
    let second = started["secret"].as_str().expect("secret").to_owned();
    let (status, confirmed) = instance
        .call(
            &admin,
            "POST",
            "/api/auth/second-factor/confirm",
            json!({"code": code_now(&second, 0)}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{confirmed}");
    instance.forget_steps().await;
    for stale in [code_now(&first, 0), old_codes[0].clone()] {
        let request = Instance::sign_in("ada@example.com", &password, Some(&stale));
        assert_eq!(instance.send(request).await.0, StatusCode::UNAUTHORIZED);
    }

    let (status, renewed) = instance
        .call(
            &admin,
            "POST",
            "/api/auth/second-factor/recovery-codes",
            confirmation(&code_now(&second, 0)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{renewed}");
    assert_ne!(renewed, confirmed);

    instance.forget_steps().await;
    let (status, body) = instance
        .call(&admin, "POST", DISABLE, confirmation(&code_now(&second, 0)))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["enabled"], false);
    assert_eq!(body["recoveryCodesLeft"], 0);
    instance.session("ada@example.com", &password, None).await;
    for action in [
        "second_factor.enabled",
        "second_factor.recovery_renewed",
        "second_factor.disabled",
    ] {
        assert!(instance.recorded(action, None).await > 0, "{action}");
    }
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn a_lost_key_locks_nobody_out() {
    let mut state = oidc_state().await;
    let mut config = (*state.config).clone();
    config.encryption_key = None;
    state.config = Arc::new(config);
    let instance = Instance::from(state).await;
    let password = strong_test_password();
    let admin = register_user(&instance.router, "Ada", "ada@example.com", &password).await;
    // Required while the key was there; the key is gone.
    crate::postgres::query(
        "INSERT INTO settings (key, value) VALUES ('second_factor_required', 'everyone')",
    )
    .execute(&instance.pool)
    .await
    .expect("requirement");
    let (_, setting) = instance.call(&admin, "GET", SETTING, json!({})).await;
    assert_eq!(setting, json!({"required": "everyone", "available": false}));
    let (_, me) = instance
        .call(&admin, "GET", "/api/auth/me", json!({}))
        .await;
    assert_eq!(me["user"]["mustEnrolSecondFactor"], false);
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn an_administrator_requires_it_and_resets_a_lost_device() {
    let instance = Instance::new().await;
    let password = strong_test_password();
    let admin = register_user(&instance.router, "Ada", "ada@example.com", &password).await;
    let (member, member_password) = instance.member(&admin, "bob@example.com").await;
    let must_enrol = async |session: &TestSession| {
        let (status, me) = instance
            .call(session, "GET", "/api/auth/me", json!({}))
            .await;
        assert_eq!(status, StatusCode::OK);
        me["user"]["mustEnrolSecondFactor"] == true
    };

    let (_, setting) = instance.call(&admin, "GET", SETTING, json!({})).await;
    assert_eq!(setting, json!({"required": "off", "available": true}));
    for (method, path) in [
        ("GET", SETTING.to_owned()),
        (
            "GET",
            format!("/api/admin/users/{}/second-factor", admin.user_id),
        ),
        (
            "POST",
            format!("/api/admin/users/{}/second-factor/reset", admin.user_id),
        ),
    ] {
        let (status, _) = instance.call(&member, method, &path, json!({})).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} as a member");
    }
    // Whoever requires it has one first.
    let everyone = json!({"required": "everyone"});
    let (status, body) = instance
        .call(&admin, "PATCH", SETTING, everyone.clone())
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code_of(&body), "second_factor_own_first");
    let (secret, _) = instance.enrol(&admin, &password).await;

    let admins = json!({"required": "admins"});
    assert_eq!(
        instance.call(&admin, "PATCH", SETTING, admins).await.0,
        StatusCode::OK
    );
    assert!(!must_enrol(&member).await);
    assert_eq!(
        instance.call(&admin, "PATCH", SETTING, everyone).await.0,
        StatusCode::OK
    );
    // Sessions already open are concerned at once.
    assert!(must_enrol(&member).await);
    assert!(!must_enrol(&admin).await);
    // Nobody turns off what is required.
    let (status, body) = instance
        .call(
            &admin,
            "POST",
            DISABLE,
            json!({"currentPassword": password, "code": code_now(&secret, 0)}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code_of(&body), "second_factor_mandatory");

    instance.enrol(&member, &member_password).await;
    assert!(!must_enrol(&member).await);

    // The device is lost: the administrator resets, every session of the account ends, and
    // the next sign-in asks for a new second factor.
    let reset = format!("/api/admin/users/{}/second-factor/reset", member.user_id);
    let (status, body) = instance.call(&admin, "POST", &reset, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["enabled"], false);
    assert_eq!(
        instance.call(&admin, "POST", &reset, json!({})).await.0,
        StatusCode::CONFLICT
    );
    let own = format!("/api/admin/users/{}/second-factor/reset", admin.user_id);
    assert_eq!(
        instance.call(&admin, "POST", &own, json!({})).await.0,
        StatusCode::FORBIDDEN
    );
    let (status, _) = instance
        .call(&member, "GET", "/api/auth/me", json!({}))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let member = instance
        .session("bob@example.com", &member_password, None)
        .await;
    assert!(must_enrol(&member).await);

    // An account that only signs in through the provider has nothing to protect here.
    instance.enrol(&member, &member_password).await;
    let (status, _) = instance
        .call(
            &admin,
            "PATCH",
            &format!("/api/admin/users/{}", member.user_id),
            json!({"authProvider": "oidc"}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let left: i64 = crate::postgres::query_scalar("SELECT count(*) FROM second_factors")
        .fetch_one(&instance.pool)
        .await
        .expect("factors");
    assert_eq!(left, 1);
    for action in ["second_factor.reset", "settings.second_factor_updated"] {
        assert!(instance.recorded(action, None).await > 0, "{action}");
    }
}
