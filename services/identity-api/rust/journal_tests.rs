//! The security journal through the HTTP service.
use super::*;

fn from_client(mut request: Request<Body>) -> Request<Body> {
    for (name, value) in [
        (
            "x-scalengi-request-id",
            "5f0f4a52-6a0e-4c0e-9d0e-2f3f7d1f6a01",
        ),
        ("x-scalengi-client-address", "192.0.2.7"),
        ("x-scalengi-user-agent", "Recipe/1.0"),
    ] {
        request
            .headers_mut()
            .insert(name, value.parse().expect("header"));
    }
    request
}

async fn send(router: &Router, request: Request<Body>) -> (StatusCode, serde_json::Value) {
    let response = router.clone().oneshot(request).await.expect("response");
    let status = response.status();
    let body = response.into_body().collect().await.expect("body");
    (
        status,
        serde_json::from_slice(&body.to_bytes()).unwrap_or_default(),
    )
}

async fn journal(router: &Router, admin: &TestSession, query: &str) -> Vec<serde_json::Value> {
    let (status, page) = send(
        router,
        signed_request(
            admin,
            "GET",
            &format!("/api/admin/security-events{query}"),
            serde_json::json!({}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    page["events"].as_array().expect("events").clone()
}

fn login(email: &str, password: &str) -> Request<Body> {
    from_client(json_request(
        "POST",
        "/api/auth/login",
        serde_json::json!({"email": email, "password": password}),
    ))
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn sign_ins_are_recorded_with_their_origin_and_the_reason_of_a_refusal() {
    let router = test_app().await;
    let (password, wrong) = (strong_test_password(), strong_test_password());
    let admin = register_user(&router, "Ada", "ada@example.com", &password).await;

    let (unknown, unknown_body) = send(&router, login("nobody@example.com", &wrong)).await;
    let (refused, refused_body) = send(&router, login("ada@example.com", &wrong)).await;
    // The person signing in cannot tell an unknown address from a wrong password.
    assert_eq!((unknown, unknown_body), (refused, refused_body));
    assert_eq!(refused, StatusCode::UNAUTHORIZED);
    assert_eq!(
        send(&router, login("ada@example.com", &password)).await.0,
        StatusCode::OK
    );

    let events = journal(&router, &admin, "?family=signin").await;
    let seen: Vec<_> = events
        .iter()
        .map(|e| {
            (
                e["action"].as_str().unwrap(),
                e["reason"].as_str(),
                e["subjectEmail"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        seen,
        [
            ("signin.succeeded", None, "ada@example.com"),
            ("signin.failed", Some("wrong_password"), "ada@example.com"),
            (
                "signin.failed",
                Some("unknown_account"),
                "nobody@example.com"
            ),
            ("signin.succeeded", None, "ada@example.com"),
        ]
    );
    assert_eq!(events[1]["clientAddress"], "192.0.2.7");
    assert_eq!(events[1]["userAgent"], "Recipe/1.0");
    assert_eq!(
        events[1]["requestId"],
        "5f0f4a52-6a0e-4c0e-9d0e-2f3f7d1f6a01"
    );
    assert_eq!(events[1]["actorId"], serde_json::Value::Null);
    let everything = serde_json::to_string(&journal(&router, &admin, "").await).unwrap();
    assert!(!everything.contains(&password) && !everything.contains(&wrong));
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn account_changes_name_what_changed_and_an_unchanged_save_is_silent() {
    let router = test_app().await;
    let admin = register_user(&router, "Ada", "ada@example.com", &strong_test_password()).await;
    let (status, created) = send(
        &router,
        signed_request(
            &admin,
            "POST",
            "/api/admin/users",
            serde_json::json!({"displayName":"Lou","email":"lou@example.com","password":strong_test_password(),"role":"member","authProvider":"local"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let uri = format!("/api/admin/users/{}", created["id"].as_str().unwrap());
    for body in [
        serde_json::json!({"role":"admin","displayName":"Lou"}),
        serde_json::json!({"displayName":"Lou"}),
        serde_json::json!({"isActive":false}),
    ] {
        let (status, _) = send(&router, signed_request(&admin, "PATCH", &uri, body)).await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _) = send(
        &router,
        signed_request(&admin, "DELETE", &uri, serde_json::json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let events = journal(&router, &admin, "?family=account&search=lou@example").await;
    let actions: Vec<_> = events
        .iter()
        .map(|e| e["action"].as_str().unwrap())
        .collect();
    assert_eq!(
        actions,
        [
            "account.deleted",
            "account.updated",
            "account.updated",
            "account.created"
        ]
    );
    assert_eq!(
        events[1]["details"],
        serde_json::json!({"activeBefore":true,"activeAfter":false})
    );
    assert_eq!(
        events[2]["details"],
        serde_json::json!({"roleBefore":"member","roleAfter":"admin"})
    );
    // The account is gone, the journal still names it.
    assert_eq!(events[0]["subjectName"], "Lou");
    assert_eq!(events[0]["actorEmail"], "ada@example.com");
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn the_journal_is_for_instance_administrators_and_filters_page_and_export() {
    let state = oidc_state().await;
    let pool = state.pool.clone();
    let router = app(state).await.expect("test app");
    let password = strong_test_password();
    let admin = register_user(&router, "Ada", "ada@example.com", &password).await;
    let (status, _) = send(
        &router,
        signed_request(
            &admin,
            "POST",
            "/api/admin/users",
            serde_json::json!({"displayName":"Lou","email":"lou@example.com","password":password,"role":"member","authProvider":"local"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let member = authenticated_session(
        router
            .clone()
            .oneshot(login("lou@example.com", &password))
            .await
            .expect("login"),
    )
    .await;
    for (method, uri, body) in [
        ("GET", "/api/admin/security-events", serde_json::json!({})),
        (
            "POST",
            "/api/admin/security-events/export",
            serde_json::json!({}),
        ),
        (
            "GET",
            "/api/admin/settings/security-retention",
            serde_json::json!({}),
        ),
        (
            "PATCH",
            "/api/admin/settings/security-retention",
            serde_json::json!({"days":0}),
        ),
    ] {
        let (status, _) = send(&router, signed_request(&member, method, uri, body.clone())).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
        let (status, _) = send(&router, json_request(method, uri, body)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {uri}");
    }

    // Pages never repeat nor skip an event.
    let all = journal(&router, &admin, "?limit=100").await;
    let (_, first) = send(
        &router,
        signed_request(
            &admin,
            "GET",
            "/api/admin/security-events?limit=2",
            serde_json::json!({}),
        ),
    )
    .await;
    let next = first["nextCursor"].as_str().expect("more events");
    let rest = journal(&router, &admin, &format!("?limit=100&before={next}")).await;
    assert_eq!(
        first["events"].as_array().unwrap().len() + rest.len(),
        all.len()
    );
    assert_eq!(rest[0], all[2]);
    assert!(
        journal(&router, &admin, "?to=2020-01-01T00:00:00Z")
            .await
            .is_empty()
    );
    assert_eq!(
        journal(
            &router,
            &admin,
            "?from=2020-01-01T00:00:00Z&outcome=success&limit=100"
        )
        .await
        .len(),
        all.len()
    );
    for bad in [
        "?outcome=x",
        "?from=yesterday",
        "?limit=0",
        "?limit=101",
        "?before=0",
        "?unknown=1",
    ] {
        let (status, _) = send(
            &router,
            signed_request(
                &admin,
                "GET",
                &format!("/api/admin/security-events{bad}"),
                serde_json::json!({}),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    }

    let (status, file) = send(
        &router,
        signed_request(
            &admin,
            "POST",
            "/api/admin/security-events/export",
            serde_json::json!({"family":"signin"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(file["truncated"], false);
    let exported = &journal(&router, &admin, "?family=journal").await[0];
    assert_eq!(exported["action"], "journal.exported");
    assert_eq!(
        exported["details"],
        serde_json::json!({"count":file["events"].as_array().unwrap().len(),"family":"signin"})
    );

    // The retention never reaches the last 30 days, even when the stored value says so.
    let retention = |days: i64| {
        signed_request(
            &admin,
            "PATCH",
            "/api/admin/settings/security-retention",
            serde_json::json!({ "days": days }),
        )
    };
    for days in [-1, 1, 29, 3651] {
        assert_eq!(
            send(&router, retention(days)).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    crate::postgres::raw_sql(
        "INSERT INTO security_events(action, outcome, created_at) VALUES \
         ('signin.old', 'success', now() - interval '31 days'), \
         ('signin.recent', 'success', now() - interval '29 days'); \
         INSERT INTO settings VALUES ('security_retention_days', '1')",
    )
    .execute(&pool)
    .await
    .expect("aged events");
    assert_eq!(crate::journal::purge(&pool).await.expect("purge"), 1);
    assert_eq!(send(&router, retention(0)).await.0, StatusCode::OK);
    let changed = &journal(&router, &admin, "?family=journal").await[0];
    assert_eq!(
        changed["details"],
        serde_json::json!({"daysBefore":1,"daysAfter":0})
    );
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn guessing_a_password_from_a_session_or_the_sign_in_leaves_its_trace() {
    let router = test_app().await;
    let password = strong_test_password();
    let admin = register_user(&router, "Ada", "ada@example.com", &password).await;
    let held = authenticated_session(
        router
            .clone()
            .oneshot(login("ada@example.com", &password))
            .await
            .expect("login"),
    )
    .await;
    for _ in 0..5 {
        send(
            &router,
            signed_request(
                &held,
                "POST",
                "/api/auth/password",
                serde_json::json!({"currentPassword":strong_test_password(),"newPassword":strong_test_password()}),
            ),
        )
        .await;
    }
    for _ in 0..45 {
        send(&router, login("ada@example.com", &strong_test_password())).await;
    }
    assert_eq!(
        journal(&router, &admin, "?family=password&outcome=failure")
            .await
            .len(),
        5
    );
    assert_eq!(
        journal(&router, &admin, "?family=session").await[0]["reason"],
        "too_many_wrong_passwords"
    );
    let locked = journal(&router, &admin, "?family=account&outcome=failure").await;
    assert_eq!(locked.len(), 1);
    assert_eq!(locked[0]["action"], "account.locked");
    // Locked: the right password is refused too, and the journal says why.
    send(&router, login("ada@example.com", &password)).await;
    assert_eq!(
        journal(&router, &admin, "?family=signin").await[0]["reason"],
        "locked_account"
    );
}
