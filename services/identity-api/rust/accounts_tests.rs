//! The paged account list of the instance (backlog #14) through the HTTP service.
use super::*;

async fn page(
    router: &Router,
    admin: &TestSession,
    query: &str,
) -> (StatusCode, serde_json::Value) {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/admin/users{query}"))
                .header("cookie", &admin.cookie)
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    let status = response.status();
    let body = response.into_body().collect().await.expect("body");
    (
        status,
        serde_json::from_slice(&body.to_bytes()).unwrap_or_default(),
    )
}

fn names(body: &serde_json::Value) -> Vec<String> {
    body["users"]
        .as_array()
        .map(|users| {
            users
                .iter()
                .filter_map(|user| user["displayName"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn the_account_list_is_paged_filtered_and_public() {
    let router = test_app().await;
    let admin = register_user(&router, "Ada", "ada@example.com", &strong_test_password()).await;
    let mut ids = Vec::new();
    for name in ["Eve", "bob", "Dan", "Cy"] {
        let response = router
            .clone()
            .oneshot(signed_request(
                &admin,
                "POST",
                "/api/admin/users",
                serde_json::json!({
                    "displayName": name,
                    "email": format!("{}@example.com", name.to_lowercase()),
                    "password": strong_test_password(),
                    "role": "member",
                    "authProvider": "local"
                }),
            ))
            .await
            .expect("create");
        assert_eq!(response.status(), StatusCode::CREATED);
        ids.push(
            response_json(response).await["id"]
                .as_str()
                .expect("id")
                .to_owned(),
        );
    }
    // Pages of two, by name without case, then address: no gap, no repeat.
    let (status, first) = page(&router, &admin, "?limit=2").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(names(&first), ["Ada", "bob"]);
    let cursor = first["nextCursor"].as_str().expect("cursor").to_owned();
    let (_, second) = page(&router, &admin, &format!("?limit=2&after={cursor}")).await;
    assert_eq!(names(&second), ["Cy", "Dan"]);
    let cursor = second["nextCursor"].as_str().expect("cursor").to_owned();
    let (_, last) = page(&router, &admin, &format!("?limit=2&after={cursor}")).await;
    assert_eq!(names(&last), ["Eve"]);
    assert!(last["nextCursor"].is_null());
    // Only the public columns.
    let user = &first["users"][0];
    for secret in [
        "passwordHash",
        "sessionVersion",
        "failedLoginAttempts",
        "lockedUntil",
    ] {
        assert!(user.get(secret).is_none(), "{secret}");
    }
    // Filters.
    let (_, chosen) = page(&router, &admin, &format!("?ids={},{}", ids[0], ids[3])).await;
    assert_eq!(names(&chosen), ["Cy", "Eve"]);
    let (_, by_address) = page(&router, &admin, "?email=BOB@example.com").await;
    assert_eq!(names(&by_address), ["bob"]);
    let (_, admins) = page(&router, &admin, "?role=admin").await;
    assert_eq!(names(&admins), ["Ada"]);
    let (_, found) = page(&router, &admin, "?search=DAN").await;
    assert_eq!(names(&found), ["Dan"]);
    // Refusals.
    for query in [
        "?limit=501",
        "?ids=1",
        "?role=owner",
        "?after=5f0f4a52-6a0e-4c0e-9d0e-2f3f7d1f6a01",
        "?unknown=1",
    ] {
        assert_eq!(
            page(&router, &admin, query).await.0,
            StatusCode::BAD_REQUEST,
            "{query}"
        );
    }
    // A member reads no list.
    let password = strong_test_password();
    let created = router
        .clone()
        .oneshot(signed_request(
            &admin,
            "POST",
            "/api/admin/users",
            serde_json::json!({
                "displayName": "Fay",
                "email": "fay@example.com",
                "password": password,
                "role": "member",
                "authProvider": "local"
            }),
        ))
        .await
        .expect("create");
    assert_eq!(created.status(), StatusCode::CREATED);
    let member = authenticated_session(
        router
            .clone()
            .oneshot(json_request(
                "POST",
                "/api/auth/login",
                serde_json::json!({"email": "fay@example.com", "password": password}),
            ))
            .await
            .expect("login"),
    )
    .await;
    assert_eq!(page(&router, &member, "").await.0, StatusCode::FORBIDDEN);
}
