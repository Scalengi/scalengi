//! Active sessions (backlog #68) through the HTTP service.
use super::*;

async fn send(router: &Router, request: Request<Body>) -> (StatusCode, serde_json::Value) {
    let response = router.clone().oneshot(request).await.expect("response");
    let status = response.status();
    let body = response.into_body().collect().await.expect("body");
    (
        status,
        serde_json::from_slice(&body.to_bytes()).unwrap_or_default(),
    )
}

fn from_browser(session: &TestSession, method: &str, uri: &str, agent: &str) -> Request<Body> {
    let mut request = signed_request(session, method, uri, serde_json::json!({}));
    for (name, value) in [
        ("x-scalengi-client-address", "192.0.2.7"),
        ("x-scalengi-user-agent", agent),
    ] {
        request
            .headers_mut()
            .insert(name, value.parse().expect("header"));
    }
    request
}

async fn sign_in(router: &Router, email: &str, password: &str) -> TestSession {
    authenticated_session(
        router
            .clone()
            .oneshot(json_request(
                "POST",
                "/api/auth/login",
                serde_json::json!({"email": email, "password": password}),
            ))
            .await
            .expect("login"),
    )
    .await
}

async fn sessions(router: &Router, session: &TestSession) -> Vec<serde_json::Value> {
    let (status, body) = send(
        router,
        from_browser(session, "GET", "/api/auth/sessions", "Laptop/1.0"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    body["sessions"].as_array().cloned().unwrap_or_default()
}

async fn me_status(router: &Router, session: &TestSession) -> StatusCode {
    send(
        router,
        from_browser(session, "GET", "/api/auth/me", "Laptop/1.0"),
    )
    .await
    .0
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn a_person_lists_their_sessions_and_closes_one_or_all_others() {
    let router = test_app().await;
    let password = strong_test_password();
    let laptop = register_user(&router, "Ada", "ada@example.com", &password).await;
    let phone = sign_in(&router, "ada@example.com", &password).await;
    let tablet = sign_in(&router, "ada@example.com", &password).await;
    for (session, agent) in [(&phone, "Phone/2.0"), (&tablet, "Tablet/3.0")] {
        let (status, _) = send(&router, from_browser(session, "GET", "/api/auth/me", agent)).await;
        assert_eq!(status, StatusCode::OK);
    }
    let listed = sessions(&router, &laptop).await;
    assert_eq!(listed.len(), 3, "{listed:?}");
    assert_eq!(
        listed.iter().filter(|s| s["current"] == true).count(),
        1,
        "only this browser is current"
    );
    let current = listed
        .iter()
        .find(|s| s["current"] == true)
        .expect("current");
    assert_eq!(current["userAgent"], "Laptop/1.0");
    assert_eq!(current["clientAddress"], "192.0.2.7");
    assert!(
        current["signedInAt"]
            .as_str()
            .is_some_and(|t| t.ends_with('Z'))
    );
    // The handle is never the session identifier carried by the cookie.
    for session in &listed {
        let handle = session["id"].as_str().expect("handle");
        assert!(!laptop.cookie.contains(handle) && !phone.cookie.contains(handle));
    }
    let phone_handle = listed
        .iter()
        .find(|s| s["userAgent"] == "Phone/2.0")
        .and_then(|s| s["id"].as_str())
        .expect("phone")
        .to_owned();
    let current_handle = current["id"].as_str().expect("handle").to_owned();

    // The current session is closed by signing out, not from the list.
    let (status, _) = send(
        &router,
        from_browser(
            &laptop,
            "DELETE",
            &format!("/api/auth/sessions/{current_handle}"),
            "Laptop/1.0",
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Without the security token nothing closes.
    let mut forged = from_browser(
        &laptop,
        "DELETE",
        &format!("/api/auth/sessions/{phone_handle}"),
        "Laptop/1.0",
    );
    forged.headers_mut().remove("x-csrf-token");
    assert_eq!(send(&router, forged).await.0, StatusCode::FORBIDDEN);

    let (status, body) = send(
        &router,
        from_browser(
            &laptop,
            "DELETE",
            &format!("/api/auth/sessions/{phone_handle}"),
            "Laptop/1.0",
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["closed"], 1);
    assert_eq!(me_status(&router, &phone).await, StatusCode::UNAUTHORIZED);
    assert_eq!(me_status(&router, &tablet).await, StatusCode::OK);
    assert_eq!(sessions(&router, &laptop).await.len(), 2);

    // Closing the others keeps this browser signed in and ends the tablet.
    let response = router
        .clone()
        .oneshot(from_browser(
            &laptop,
            "POST",
            "/api/auth/sessions/close-others",
            "Laptop/1.0",
        ))
        .await
        .expect("close others");
    let laptop = authenticated_session_or_same(response, &laptop).await;
    assert_eq!(me_status(&router, &tablet).await, StatusCode::UNAUTHORIZED);
    assert_eq!(me_status(&router, &laptop).await, StatusCode::OK);
    let listed = sessions(&router, &laptop).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0]["current"], true);
    assert_eq!(listed[0]["id"], current_handle.as_str());

    let (status, page) = send(
        &router,
        from_browser(
            &laptop,
            "GET",
            "/api/admin/security-events?family=session",
            "Laptop/1.0",
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let actions: Vec<&str> = page["events"]
        .as_array()
        .expect("events")
        .iter()
        .filter_map(|e| e["action"].as_str())
        .collect();
    assert!(actions.contains(&"session.revoked"), "{actions:?}");
    assert!(actions.contains(&"session.others_revoked"), "{actions:?}");
}

/// Close-others answers with the same session, under a new identifier.
async fn authenticated_session_or_same(
    response: axum::response::Response,
    before: &TestSession,
) -> TestSession {
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = response
        .headers()
        .get("set-cookie")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| before.cookie.clone());
    assert_eq!(
        response_json(response).await["closed"],
        1,
        "the tablet only"
    );
    TestSession {
        cookie,
        csrf: before.csrf.clone(),
        user_id: before.user_id.clone(),
    }
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn an_administrator_closes_every_session_of_an_account() {
    let router = test_app().await;
    let admin = register_user(&router, "Ada", "ada@example.com", &strong_test_password()).await;
    let member_password = strong_test_password();
    let (status, created) = send(
        &router,
        signed_request(
            &admin,
            "POST",
            "/api/admin/users",
            serde_json::json!({
                "displayName": "Grace",
                "email": "grace@example.com",
                "password": member_password,
                "role": "member",
                "authProvider": "local"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let member_id = created["id"].as_str().expect("member").to_owned();
    // A password set by an administrator is changed at the first sign-in.
    let first = sign_in(&router, "grace@example.com", &member_password).await;
    let new_password = strong_test_password();
    let changed = router
        .clone()
        .oneshot(signed_request(
            &first,
            "POST",
            "/api/auth/password",
            serde_json::json!({"currentPassword": member_password, "newPassword": new_password}),
        ))
        .await
        .expect("password");
    let first = authenticated_session(changed).await;
    let second = sign_in(&router, "grace@example.com", &new_password).await;
    assert_eq!(me_status(&router, &first).await, StatusCode::OK);
    assert_eq!(me_status(&router, &second).await, StatusCode::OK);

    let member_route = format!("/api/admin/users/{}/sessions/close", admin.user_id);
    assert_eq!(
        send(
            &router,
            signed_request(&second, "POST", &member_route, serde_json::json!({}))
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
        "a member closes no one's sessions"
    );
    let (status, body) = send(
        &router,
        signed_request(
            &admin,
            "POST",
            &format!("/api/admin/users/{member_id}/sessions/close"),
            serde_json::json!({}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["closed"], 2);
    assert_eq!(me_status(&router, &first).await, StatusCode::UNAUTHORIZED);
    assert_eq!(me_status(&router, &second).await, StatusCode::UNAUTHORIZED);
    assert_eq!(me_status(&router, &admin).await, StatusCode::OK);
    // Their own sessions are closed from their account page.
    assert_eq!(
        send(
            &router,
            signed_request(
                &admin,
                "POST",
                &format!("/api/admin/users/{}/sessions/close", admin.user_id),
                serde_json::json!({}),
            ),
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    // The account signs in again.
    let again = sign_in(&router, "grace@example.com", &new_password).await;
    assert_eq!(me_status(&router, &again).await, StatusCode::OK);
}
