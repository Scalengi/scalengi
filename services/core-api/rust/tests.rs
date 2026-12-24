use crate::{
    context::{Session, User},
    domain::{modeling, semantics},
    infrastructure::identity::Identity,
    modules::{
        authorization::public::{Actor, CORE_PERMISSIONS, Permissions, Role},
        catalog::public::{self as catalog, Level},
        documents::public as documents,
    },
    protocol::{Protocol, normalize},
};
use serde_json::{Value, json};
use std::collections::HashSet;
#[test]
fn native_wire_parity() -> Result<(), Box<dyn std::error::Error>> {
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let fixtures: Value = normalize(&serde_json::from_str(include_str!(
        "../protocol/native-fixtures.json"
    ))?)
    .map_err(|e| e.code.to_string())?;
    for case in fixtures["transactions"].as_array().ok_or("cases")? {
        let result = modeling::apply(
            &case["document"],
            case["revision"].as_u64().ok_or("revision")?,
            &case["transaction"],
            &p,
        );
        if let Some(expected) = case.get("error") {
            assert_eq!(
                result.err().map(|e| e.code()),
                expected.as_str(),
                "{}",
                case["name"]
            );
        } else {
            assert_eq!(
                result.map_err(|e| e.code().to_string())?,
                case["expected"],
                "{}",
                case["name"]
            );
        }
        assert_eq!(
            documents::fingerprint(&case["transaction"]).map_err(|e| e.code.to_string())?,
            case["fingerprint"].as_str().ok_or("fingerprint")?,
            "{}",
            case["name"]
        );
    }
    for case in fixtures["semantic"].as_array().ok_or("semantics")? {
        let expected = case["issues"]
            .as_array()
            .ok_or("issues")?
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect::<HashSet<_>>();
        assert_eq!(
            semantics::issues(&case["document"], &p).map_err(|e| e.code().to_string())?,
            expected
        );
    }
    for doc in fixtures["valid"].as_array().ok_or("valid")? {
        modeling::validate(doc, &p).map_err(|e| e.code().to_string())?;
    }
    Ok(())
}
fn actor_with(role: Role, keys: &[&str]) -> Actor {
    Actor {
        user: uuid::Uuid::new_v4(),
        org: uuid::Uuid::new_v4(),
        role,
        permissions: Permissions::of(keys.iter().map(|key| (*key).to_owned())),
        content: None,
    }
}
const MEMBER: &[&str] = &[
    "process.read",
    "process.edit",
    "process.share",
    "process.versions",
    "catalog.create_process",
    "catalog.configure",
];
#[test]
fn permissions_fail_closed() {
    let a = actor_with(Role::Member, MEMBER);
    assert_eq!(catalog::permission(&a, uuid::Uuid::new_v4(), &[]), None);
    assert_eq!(
        catalog::permission(&a, uuid::Uuid::new_v4(), &[json!("view"), json!("manage")]),
        Some(Level::Manage)
    );
    assert_eq!(catalog::permission(&a, a.user, &[]), Some(Level::Manage));
    assert!(a.admin().is_err());
    assert!(a.owner().is_err());
    // Without any permission, not even a granted catalog is visible.
    let none = actor_with(Role::Member, &[]);
    assert_eq!(catalog::permission(&none, none.user, &[]), None);
}
#[test]
fn access_role_caps_resource_grants() {
    // D4: a viewer granted "manage" on a catalog, or owning it, can only read it.
    let viewer = actor_with(Role::Member, &["process.read", "process.export"]);
    assert_eq!(
        catalog::permission(&viewer, uuid::Uuid::new_v4(), &[json!("manage")]),
        Some(Level::View)
    );
    assert_eq!(
        catalog::permission(&viewer, viewer.user, &[]),
        Some(Level::View)
    );
    let creator = actor_with(Role::Member, &["process.read", "catalog.create_process"]);
    assert_eq!(
        catalog::permission(&creator, uuid::Uuid::new_v4(), &[json!("manage")]),
        Some(Level::Create)
    );
    assert!(viewer.require("process.edit").is_err());
    // D2: the system administrator holds every permission without stored rows.
    let admin = actor_with(Role::Admin, &[]);
    assert!(CORE_PERMISSIONS.iter().all(|key| admin.can(key)));
    assert!(admin.can("data.keys"));
}
/// ADR 0041: a catalogue right covers every category; a category right adds
/// to it, on that category only, within the access role permission of the action.
#[test]
fn category_rights_add_to_catalogue_rights() {
    let write = catalog::may_write_category;
    assert!(write(Some(Level::Create), None, false));
    assert!(write(Some(Level::Manage), Some("view"), false));
    assert!(write(None, Some("edit"), true));
    assert!(write(None, Some("create"), true));
    assert!(write(Some(Level::View), Some("edit"), true));
    assert!(!write(Some(Level::View), Some("view"), true));
    assert!(!write(Some(Level::View), None, true));
    assert!(
        !write(None, Some("edit"), false),
        "the access role still caps the category right"
    );
    assert!(
        !write(None, None, true),
        "an entry without category needs a catalogue right"
    );
}
#[test]
fn administration_permissions_are_independent() {
    // A light administrator holds only the administration keys it was given.
    let auditor = actor_with(Role::Member, &["audit.read"]);
    assert!(auditor.require("audit.read").is_ok());
    for key in [
        "members.manage",
        "roles.manage",
        "functions.manage",
        "auth.manage",
        "org.settings",
        "metamodel.manage",
        "odata.manage",
    ] {
        assert!(auditor.require(key).is_err(), "{key}");
    }
    assert!(auditor.admin().is_err());
    let functions = actor_with(Role::Member, &["functions.manage"]);
    assert!(functions.can("functions.manage") && !functions.can("roles.manage"));
    for key in [
        "metamodel.manage",
        "odata.manage",
        "functions.manage",
        "audit.read",
        "auth.manage",
    ] {
        assert!(CORE_PERMISSIONS.contains(&key), "{key}");
    }
}
#[test]
fn diagram_deletion_needs_ownership_or_catalog_management() {
    // The owner while they still write in the catalogue or
    // category (level Créer), administrator, or catalog "manage" level.
    let member = actor_with(Role::Member, MEMBER);
    let other = uuid::Uuid::new_v4();
    assert!(catalog::may_delete(
        &member,
        member.user,
        Some(Level::View),
        true
    ));
    assert!(catalog::may_delete(
        &member,
        member.user,
        Some(Level::Create),
        true
    ));
    // An owner who lost every write right keeps the entry but cannot delete it.
    assert!(!catalog::may_delete(
        &member,
        member.user,
        Some(Level::View),
        false
    ));
    assert!(catalog::may_delete(
        &member,
        other,
        Some(Level::Manage),
        false
    ));
    assert!(!catalog::may_delete(
        &member,
        other,
        Some(Level::Create),
        true
    ));
    assert!(!catalog::may_delete(
        &member,
        other,
        Some(Level::View),
        true
    ));
    assert!(!catalog::may_delete(&member, other, None, true));
    // Administrators reach every catalog at the "manage" level.
    let admin = actor_with(Role::Admin, &[]);
    let level = catalog::permission(&admin, other, &[]);
    assert!(catalog::may_delete(&admin, other, level, false));
    // A member granted "manage" without catalog.configure is capped to "create".
    let creator = actor_with(
        Role::Member,
        &["process.read", "process.edit", "catalog.create_process"],
    );
    let level = catalog::permission(&creator, other, &[json!("manage")]);
    assert!(!catalog::may_delete(&creator, other, level, true));
}
#[test]
fn core_permissions_match_the_public_contract() -> Result<(), String> {
    let source = include_str!("../../../packages/contracts/src/workspace.ts");
    let start = source
        .find("export const corePermissions = [")
        .ok_or("corePermissions missing")?;
    let end = start + source[start..].find("] as const").ok_or("end missing")?;
    let keys: Vec<&str> = source[start..end].split('"').skip(1).step_by(2).collect();
    assert_eq!(keys, CORE_PERMISSIONS);
    Ok(())
}
#[test]
fn identity_destinations_are_fixed() -> Result<(), String> {
    let protocol = std::sync::Arc::new(Protocol::load().map_err(|e| e.code.to_owned())?);
    for url in [
        "https://user:secret@example.invalid/",
        "http://example.invalid/path",
        "ftp://example.invalid/",
        "http://example.invalid/?secret=abc",
    ] {
        assert!(Identity::new(url, false, protocol.clone()).is_err());
    }
    assert_eq!(
        crate::infrastructure::identity::cookie(
            "analytics=secret; scalengi_session=opaque; __Host-scalengi_session=secure",
            true
        ),
        "__Host-scalengi_session=secure"
    );
    Ok(())
}
#[test]
fn csrf_rejects_foreign_missing_and_different_byte_lengths() {
    let s = Session {
        user: User {
            id: uuid::Uuid::new_v4(),
            email: "member@scalengi.invalid".into(),
            display_name: "Member".into(),
            is_active: true,
            must_change_password: false,
            must_enrol_second_factor: false,
            auth_provider: "local".into(),
        },
        csrf_token: "a".repeat(32),
        installation_profile: "standard".into(),
        cookies: vec![],
    };
    for (origin, csrf) in [
        ("https://foreign.invalid", s.csrf_token.as_str()),
        ("http://localhost", "é"),
        ("http://localhost", "wrong"),
    ] {
        let mut h = axum::http::HeaderMap::new();
        if let Ok(v) = origin.parse() {
            h.insert("origin", v);
        }
        if let Ok(v) = csrf.parse() {
            h.insert("x-csrf-token", v);
        }
        assert!(crate::http::csrf::mutation(&s, &h, "http://localhost").is_err());
    }
}
#[test]
fn strict_transport_refinements() -> Result<(), String> {
    let p = Protocol::load().map_err(|e| e.code.to_owned())?;
    assert!(
        p.input(
            "catalogInput",
            json!({"name":"x","libraryKeys":["bpmn","bpmn"]})
        )
        .is_err()
    );
    assert!(
        p.input("permissionInput", json!({"permission":"view"}))
            .is_err()
    );
    assert!(
        p.input("organizationInput", json!({"name":"x","orgId":"forged"}))
            .is_err()
    );
    assert!(
        p.input(
            "collaborationUpdateInput",
            json!({"sequence":1,"presence":{"selectedElementIds":["x","x"]}})
        )
        .is_err()
    );
    assert!(p.input("organizationInput", json!({"name":"   "})).is_err());
    Ok(())
}

#[tokio::test]
async fn native_http_contract_routes_and_error_correlation()
-> Result<(), Box<dyn std::error::Error>> {
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use std::sync::Arc;
    use tokio::sync::{Mutex, Semaphore, watch};
    use tower::ServiceExt;
    let protocol = Arc::new(Protocol::load().map_err(|e| e.code.to_owned())?);
    let state = crate::composition::State {
        workspace: Some(crate::application::workspace::Workspace::new(
            sqlx_postgres::PgPoolOptions::new().connect_lazy("postgresql://localhost/scalengi")?,
            protocol.clone(),
            crate::infrastructure::collaboration::Temporary::memory(),
            Arc::new(
                crate::application::releases::Releases::new(None, false)
                    .map_err(|e| e.code.to_owned())?,
            ),
        )),
        identity: Some(
            Identity::new("http://127.0.0.1:9", false, protocol.clone())
                .map_err(|e| e.code.to_owned())?,
        ),
        host: "127.0.0.1".into(),
        port: 0,
        origin: Some("http://localhost".into()),
        any_address: false,
        protocol,
        web_root: None,
        remote: None,
        production: true,
        trusted_proxies: crate::infrastructure::proxies::TrustedProxies::fixed(vec![]),
        limits: Arc::new(Mutex::new(
            crate::infrastructure::rate_limit::Fallback::new(std::time::Instant::now()),
        )),
        streams: Arc::new(Semaphore::new(200)),
        shutdown: watch::channel(false).0,
        extension_tasks: Arc::new(Mutex::new(Vec::new())),
        default_locale: "en",
    };
    // The same instance as the one-machine install runs it: any address signs in.
    let mut open_state = state.clone();
    open_state.any_address = true;
    let open = crate::http::router(open_state).map_err(|e| e.code.to_owned())?;
    let router = crate::http::router(state).map_err(|e| e.code.to_owned())?;
    // The screens before sign-in take the instance language: English on a fresh install.
    let capabilities = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/capabilities")
                .body(Body::empty())?,
        )
        .await?;
    assert_eq!(capabilities.status(), 200);
    let body: Value = serde_json::from_slice(&to_bytes(capabilities.into_body(), 1 << 16).await?)?;
    assert_eq!(
        body,
        json!({"workspace": true, "defaultLocale": "en", "publicOrigin": "http://localhost"})
    );
    // Signing in from another address names the cause; a missing Origin stays a CSRF refusal.
    for (path, origin, code) in [
        (
            "/api/auth/login",
            Some("http://192.168.1.50:8080"),
            "ORIGIN_MISMATCH",
        ),
        ("/api/auth/login", None, "CSRF_REJECTED"),
        (
            "/api/auth/logout",
            Some("http://192.168.1.50:8080"),
            "CSRF_REJECTED",
        ),
    ] {
        let mut request = Request::builder()
            .method("POST")
            .uri(path)
            .header("content-type", "application/json");
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        let refused = router
            .clone()
            .oneshot(request.body(Body::from(r#"{"email":"a@example.org","password":"x"}"#))?)
            .await?;
        assert_eq!(refused.status(), 403, "{path} {origin:?}");
        let body: Value = serde_json::from_slice(&to_bytes(refused.into_body(), 1 << 16).await?)?;
        assert_eq!(body["error"], code, "{path} {origin:?}");
    }
    let capabilities = open
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/capabilities")
                .body(Body::empty())?,
        )
        .await?;
    let body: Value = serde_json::from_slice(&to_bytes(capabilities.into_body(), 1 << 16).await?)?;
    assert_eq!(body["publicOrigin"], Value::Null);
    for (host, origin, accepted) in [
        ("192.168.1.50:8080", "http://192.168.1.50:8080", true),
        ("scalengi.lan", "http://scalengi.lan", true),
        ("192.168.1.50:8080", "http://localhost", true),
        // Another site, another port or another scheme is still another origin.
        ("192.168.1.50:8080", "http://evil.example", false),
        ("192.168.1.50:8080", "http://192.168.1.50:9090", false),
        ("192.168.1.50:8080", "https://192.168.1.50:8080", false),
        ("192.168.1.50:8080", "null", false),
    ] {
        // An empty body passes the origin check, then fails on its content.
        let answer = open
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/login")
                    .header("host", host)
                    .header("origin", origin)
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(
            answer.status(),
            if accepted { 400 } else { 403 },
            "{host} {origin}"
        );
    }
    let contract: Value =
        serde_json::from_str(include_str!("../../../docs/contracts/core-openapi.json"))?;
    // The instance serves the very document generated from the manifest, without a session.
    let served = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/openapi.json")
                .body(Body::empty())?,
        )
        .await?;
    assert_eq!(served.status(), 200);
    assert_eq!(served.headers()["content-type"], "application/json");
    let body: Value = serde_json::from_slice(&to_bytes(served.into_body(), 4 << 20).await?)?;
    assert_eq!(body, contract);
    for (path, methods) in contract["paths"].as_object().ok_or("paths")? {
        if !path.starts_with("/api/v1/")
            || [
                "/api/v1/platform",
                "/api/v1/capabilities",
                "/api/v1/extensions",
                // Branding of the pages served before sign-in.
                "/api/v1/branding",
                "/api/v1/branding/icon",
                "/api/v1/branding/logo",
                "/api/v1/openapi.json",
            ]
            .contains(&path.as_str())
        {
            continue;
        }
        let mut concrete = path.clone();
        while let Some(start) = concrete.find('{') {
            let end = concrete[start..].find('}').ok_or("parameter")? + start;
            concrete.replace_range(start..=end, "c38ac6c9-7a4c-4810-8c7b-1278ffde6121");
        }
        for method in methods.as_object().ok_or("methods")?.keys() {
            if !["get", "post", "put", "delete"].contains(&method.as_str()) {
                continue;
            }
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method.to_uppercase().as_str())
                        .uri(&concrete)
                        .header("x-request-id", "forged")
                        .body(Body::empty())?,
                )
                .await?;
            assert_eq!(response.status(), 401, "{method} {path}");
            let request_id = response.headers()["x-request-id"].to_str()?.to_owned();
            assert!(uuid::Uuid::parse_str(&request_id).is_ok());
            assert_eq!(response.headers()["x-content-type-options"], "nosniff");
            assert_eq!(response.headers()["cache-control"], "no-store");
            assert_eq!(
                response.headers()["cross-origin-resource-policy"],
                "same-origin"
            );
            assert_eq!(
                response.headers()["cross-origin-opener-policy"],
                "same-origin"
            );
            assert_eq!(
                response.headers()["cross-origin-embedder-policy"],
                "require-corp"
            );
            assert!(
                response.headers()["content-security-policy"]
                    .to_str()?
                    .contains("form-action 'self'")
            );
            assert!(response.headers().contains_key("strict-transport-security"));
            let payload: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), 1024).await?)?;
            assert_eq!(
                payload,
                json!({"error":"UNAUTHORIZED", "requestId":request_id})
            );
        }
    }
    Ok(())
}

#[test]
fn domain_imports_are_pure() -> Result<(), Box<dyn std::error::Error>> {
    use syn::visit::Visit;
    struct Check;
    impl<'ast> Visit<'ast> for Check {
        fn visit_path(&mut self, path: &'ast syn::Path) {
            let parts = path
                .segments
                .iter()
                .map(|s| s.ident.to_string())
                .collect::<Vec<_>>();
            if let Some(root) = parts.first() {
                assert!(
                    [
                        "super",
                        "self",
                        "serde_json",
                        "std",
                        "modeling",
                        "u8",
                        "u64",
                        "str",
                        "uuid"
                    ]
                    .contains(&root.as_str())
                        || path.segments.len() == 1
                        || root.chars().next().is_some_and(char::is_uppercase),
                    "Unexpected domain path: {parts:?}"
                );
                assert!(
                    ![
                        "http",
                        "infrastructure",
                        "composition",
                        "modules",
                        "protocol",
                        "fs",
                        "net",
                        "process",
                        "thread",
                        "env",
                        "new_v4"
                    ]
                    .iter()
                    .any(|s| parts.iter().any(|p| p == s)),
                    "I/O or adapter in domain: {parts:?}"
                );
            }
            syn::visit::visit_path(self, path);
        }
        fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
            fn inspect(tree: &syn::UseTree, prefix: &str) {
                match tree {
                    syn::UseTree::Path(p) => {
                        let name = p.ident.to_string();
                        if prefix.is_empty() {
                            assert!(
                                ["super", "self", "serde_json", "std"].contains(&name.as_str()),
                                "Domain import: {name}"
                            );
                        } else {
                            assert!(
                                !["fs", "net", "process", "thread", "env"].contains(&name.as_str()),
                                "Domain I/O import: {name}"
                            );
                        }
                        inspect(&p.tree, &name);
                    }
                    syn::UseTree::Group(g) => {
                        for tree in &g.items {
                            inspect(tree, prefix);
                        }
                    }
                    syn::UseTree::Name(n) if prefix.is_empty() => assert!(
                        ["super", "self", "serde_json", "std"]
                            .contains(&n.ident.to_string().as_str())
                    ),
                    syn::UseTree::Rename(n) if prefix.is_empty() => assert!(
                        ["super", "self", "serde_json", "std"]
                            .contains(&n.ident.to_string().as_str())
                    ),
                    _ => {}
                }
            }
            inspect(&item.tree, "");
        }
    }
    for source in [
        include_str!("domain/mod.rs"),
        include_str!("domain/modeling.rs"),
        include_str!("domain/semantics.rs"),
    ] {
        Check.visit_file(&syn::parse_file(source)?);
    }
    Ok(())
}

#[tokio::test]
async fn identity_response_validation_and_cookie_renewal() -> Result<(), Box<dyn std::error::Error>>
{
    use axum::{
        Router,
        extract::State,
        http::{HeaderValue, header},
        response::IntoResponse,
        routing::get,
    };
    use std::{collections::VecDeque, sync::Arc};
    let session = json!({"user":{"id":uuid::Uuid::new_v4(),"email":"fixture@scalengi.invalid","displayName":"Fixture","role":"provider-admin","authProvider":"local","createdAt":"2026-10-10T09:00:00Z","isActive":true},"csrfToken":"a".repeat(32),"installationProfile":"standard"});
    let good = "scalengi_session=fixture; Path=/; HttpOnly; SameSite=Lax";
    let replies = Arc::new(tokio::sync::Mutex::new(VecDeque::from([
        (session.to_string(), good.to_owned()),
        (session.to_string(), "scalengi_session=unsafe; Path=/; SameSite=Lax".into()),
        (session.to_string(), "scalengi_session=unsafe; Path=/; HttpOnly; SameSite=Lax; Domain=example.invalid".into()),
        ("x".repeat(65537), String::new()),
        ("{}".into(), String::new()),
        (json!({"user":session["user"],"csrfToken":"a".repeat(32),"installationProfile":"admin"}).to_string(), String::new()),
        (session.to_string(), good.to_owned()),
    ])));
    type Replies = Arc<tokio::sync::Mutex<VecDeque<(String, String)>>>;
    let app = Router::new()
        .route(
            "/api/auth/me",
            get(|State(queue): State<Replies>| async move {
                match queue.lock().await.pop_front() {
                    Some((body, cookie)) => {
                        let mut response = body.into_response();
                        if let Ok(value) = HeaderValue::from_str(&cookie) {
                            response.headers_mut().insert(header::SET_COOKIE, value);
                        }
                        response
                    }
                    None => axum::http::StatusCode::NOT_FOUND.into_response(),
                }
            }),
        )
        .with_state(replies);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let provider = Identity::new(
        &url,
        false,
        Arc::new(Protocol::load().map_err(|e| e.code.to_owned())?),
    )
    .map_err(|e| e.code.to_owned())?;
    let first = provider
        .session("scalengi_session=fixture")
        .await
        .map_err(|e| e.code.to_owned())?;
    assert_eq!(first.cookies, vec![good]);
    assert!(serde_json::to_value(&first)?["user"].get("role").is_none());
    for expected in [
        "UNSAFE_IDENTITY_COOKIE",
        "UNSAFE_IDENTITY_COOKIE",
        "IDENTITY_UNAVAILABLE",
        "IDENTITY_UNAVAILABLE",
        "IDENTITY_UNAVAILABLE",
    ] {
        assert_eq!(
            provider
                .session("scalengi_session=fixture")
                .await
                .err()
                .map(|e| e.code),
            Some(expected)
        );
    }
    let secure = Identity::new(
        &url,
        true,
        Arc::new(Protocol::load().map_err(|e| e.code.to_owned())?),
    )
    .map_err(|e| e.code.to_owned())?;
    assert_eq!(
        secure
            .session("__Host-scalengi_session=fixture")
            .await
            .err()
            .map(|e| e.code),
        Some("UNSAFE_IDENTITY_COOKIE")
    );
    task.abort();
    let error = crate::error::Error::from(sqlx_core::error::Error::Io(std::io::Error::other(
        "private-sensitive-detail",
    )));
    assert_eq!(error.code, "INTERNAL_ERROR");
    let payload = axum::body::to_bytes(error.into_response().into_body(), 1024).await?;
    assert!(!String::from_utf8(payload.to_vec())?.contains("private-sensitive-detail"));
    Ok(())
}

#[test]
fn configuration_is_native_complete_and_secret_free() {
    use crate::config::Config;
    fn parse(values: &[(&str, &str)]) -> crate::error::Result<Config> {
        Config::parse(|key| {
            values
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value.to_string())
        })
    }
    for values in [
        vec![("PORT", "65536")],
        vec![("HOST", " ")],
        vec![("NODE_ENV", "unknown")],
        vec![("PORT", "0")],
        vec![("DATABASE_URL", "postgresql://user:private-secret@host/db")],
        vec![
            ("DATABASE_URL", "postgresql://host/db"),
            ("IDENTITY_URL", "http://identity/path"),
            ("PUBLIC_ORIGIN", "http://localhost"),
        ],
        vec![
            ("DATABASE_URL", "file:///private-secret"),
            ("IDENTITY_URL", "http://identity"),
            ("PUBLIC_ORIGIN", "http://localhost"),
        ],
        vec![
            ("NODE_ENV", "production"),
            ("DATABASE_URL", "postgresql://host/db"),
            ("IDENTITY_URL", "http://identity"),
            ("PUBLIC_ORIGIN", "http://localhost"),
        ],
        vec![("WEB_ROOT", "relative/path")],
    ] {
        let error = match parse(&values) {
            Err(error) => error,
            Ok(_) => panic!("Unsafe configuration accepted"),
        };
        assert_eq!(error.code, "INVALID_REQUEST");
        assert!(!format!("{error:?}").contains("private-secret"));
    }
    let full = [
        ("DATABASE_URL", "postgresql://host/db"),
        ("IDENTITY_URL", "http://identity"),
        ("PUBLIC_ORIGIN", "http://localhost"),
    ];
    assert!(parse(&full).is_ok());
    let mut single = full.to_vec();
    single.retain(|(key, _)| *key != "PUBLIC_ORIGIN");
    single.extend([
        ("NODE_ENV", "production"),
        ("PUBLIC_ORIGIN", "https://scalengi.invalid"),
    ]);
    assert!(parse(&single).is_ok());
    // Any address is for the one-machine install: an HTTPS origin stays exact.
    let any = ("SCALENGI_ANY_ADDRESS", "true");
    assert!(matches!(parse(&full), Ok(config) if !config.any_address));
    assert!(matches!(parse(&[&full[..], &[any]].concat()), Ok(config) if config.any_address));
    assert!(matches!(parse(&[&single[..], &[any]].concat()), Ok(config) if !config.any_address));
    // The one-machine compose.yml: production follows the HTTPS address.
    let with = |extra: &[(&'static str, &'static str)]| parse(&[&full[..2], extra].concat());
    let auto = ("NODE_ENV", "auto");
    assert!(matches!(
        with(&[auto, any, ("PUBLIC_ORIGIN", "http://localhost")]),
        Ok(config) if !config.production && config.any_address
    ));
    assert!(matches!(
        with(&[auto, any, ("PUBLIC_ORIGIN", "https://scalengi.invalid")]),
        Ok(config) if config.production && !config.any_address
    ));
    // Trusted proxies are addresses or host names, never a mistyped address.
    assert!(matches!(
        parse(&[("TRUSTED_PROXY_IPS", "10.0.0.2, caddy")]),
        Ok(config) if config.trusted_proxies.len() == 1 && config.proxy_names == ["caddy"]
    ));
    for wrong in [
        "10.0.0.256",
        "0.0.0.0",
        "10.0.0.0/8",
        "caddy:80",
        "http://caddy",
    ] {
        assert!(parse(&[("TRUSTED_PROXY_IPS", wrong)]).is_err(), "{wrong}");
    }
    // One Core process: asking for several, or for a shared store, is refused.
    for (key, value) in [
        ("SCALENGI_MULTI_INSTANCE", "true"),
        ("SCALENGI_MULTI_INSTANCE", "yes"),
        ("REDIS_URL", "redis://host/0"),
    ] {
        let mut config = full.to_vec();
        config.push((key, value));
        assert!(parse(&config).is_err());
    }
    let mut single_flag = full.to_vec();
    single_flag.push(("SCALENGI_MULTI_INSTANCE", "false"));
    assert!(parse(&single_flag).is_ok());
    assert!(parse(&[("NODE_ENV", "test"), ("PORT", "0")]).is_ok());
}

#[test]
fn extension_services_need_a_workspace_a_private_url_and_a_long_secret() {
    use crate::config::{Config, ServiceConfig};
    const SECRET: &str = "private-secret-0123456789abcdef-0123";
    fn parse(values: &[(&str, &str)]) -> crate::error::Result<Config> {
        Config::parse(|key| {
            values
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value.to_string())
        })
    }
    let workspace = [
        ("DATABASE_URL", "postgresql://host/db"),
        ("IDENTITY_URL", "http://identity"),
        ("PUBLIC_ORIGIN", "http://localhost"),
    ];
    let with = |extra: &[(&'static str, &'static str)]| {
        let mut values = workspace.to_vec();
        values.extend_from_slice(extra);
        parse(&values)
    };
    let accepted = match with(&[
        ("SCALENGI_EXTENSIONS", "telemetry=http://telemetry:4100"),
        ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
    ]) {
        Ok(config) => config,
        Err(_) => panic!("Valid extension configuration refused"),
    };
    assert_eq!(accepted.extensions.len(), 1);
    assert_eq!(accepted.extensions[0].id, "telemetry");
    assert!(matches!(with(&[]), Ok(config) if config.extensions.is_empty()));
    for extra in [
        // No secret, a short one, or both sources at once.
        vec![("SCALENGI_EXTENSIONS", "telemetry=http://telemetry:4100")],
        vec![
            ("SCALENGI_EXTENSIONS", "telemetry=http://telemetry:4100"),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", "private-secret"),
        ],
        vec![
            ("SCALENGI_EXTENSIONS", "telemetry=http://telemetry:4100"),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET_FILE", "/nonexistent"),
        ],
        // Malformed identifier, URL with a path or credentials, duplicate.
        vec![
            ("SCALENGI_EXTENSIONS", "Telemetry=http://telemetry:4100"),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
        ],
        vec![
            (
                "SCALENGI_EXTENSIONS",
                "telemetry=http://telemetry:4100/internal",
            ),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
        ],
        vec![
            (
                "SCALENGI_EXTENSIONS",
                "telemetry=http://user:private-secret@telemetry:4100",
            ),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
        ],
        vec![
            (
                "SCALENGI_EXTENSIONS",
                "telemetry=http://a:4100,telemetry=http://b:4100",
            ),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
        ],
        vec![("SCALENGI_EXTENSIONS", "telemetry")],
    ] {
        let error = match with(&extra) {
            Err(error) => error,
            Ok(_) => panic!("Unsafe extension configuration accepted"),
        };
        assert!(!format!("{error:?}").contains("private-secret"));
    }
    // Without sessions and organizations there is nothing for a gateway to check.
    assert!(
        parse(&[
            ("SCALENGI_EXTENSIONS", "telemetry=http://telemetry:4100"),
            ("SCALENGI_EXTENSION_TELEMETRY_SECRET", SECRET),
        ])
        .is_err()
    );
    let service = |values: &[(&str, &str)]| {
        ServiceConfig::parse(|key| {
            values
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value.to_string())
        })
    };
    assert!(
        service(&[
            ("DATABASE_URL", "postgresql://host/db"),
            ("SCALENGI_EXTENSION_SECRET", SECRET),
        ])
        .is_ok_and(|config| config.port == 4100 && !config.production)
    );
    for values in [
        vec![("SCALENGI_EXTENSION_SECRET", SECRET)],
        vec![("DATABASE_URL", "postgresql://host/db")],
        vec![
            ("DATABASE_URL", "postgresql://host/db"),
            ("SCALENGI_EXTENSION_SECRET", "private-secret"),
        ],
        vec![
            ("DATABASE_URL", "file:///private-secret"),
            ("SCALENGI_EXTENSION_SECRET", SECRET),
        ],
    ] {
        assert!(service(&values).is_err());
    }
}

#[tokio::test]
async fn identity_relay_rejects_unapproved_paths_before_network_io() -> Result<(), String> {
    let protocol = std::sync::Arc::new(Protocol::load().map_err(|e| e.code.to_owned())?);
    let identity =
        Identity::new("http://127.0.0.1:9", false, protocol).map_err(|e| e.code.to_owned())?;
    for (method, path) in [
        ("POST", "/api/admin/users"),
        ("POST", "/api/auth/register"),
        ("DELETE", "/api/auth/me"),
    ] {
        assert_eq!(
            identity
                .call(path, method, "", "", "", None)
                .await
                .err()
                .map(|e| e.code),
            Some("NOT_FOUND")
        );
    }
    assert_eq!(
        identity.session("").await.err().map(|e| e.code),
        Some("UNAUTHORIZED")
    );
    Ok(())
}

#[test]
fn optional_module_routes_carry_their_module_tag() -> Result<(), Box<dyn std::error::Error>> {
    // The documentation tells integrators which module a route needs; it must agree
    // with what the server enforces (`Operation::required_modules`).
    let manifest: Value = serde_json::from_str(include_str!("../protocol/routes.json"))?;
    let docs: Value = serde_json::from_str(include_str!("../protocol/route-docs.json"))?;
    let module_tags = [
        ("inventory", "Inventories"),
        ("feedback", "Feedback"),
        ("cases", "Cases"),
    ];
    for entry in manifest.as_array().ok_or("routes")? {
        let name = entry["operation"].as_str().ok_or("operation")?;
        let operation: crate::application::request::Operation =
            serde_json::from_value(json!(name))?;
        let tag = docs["operations"][name]["tag"].as_str().ok_or("tag")?;
        let expected = module_tags
            .iter()
            .find(|(module, _)| operation.required_modules() == [*module])
            .map(|(_, tag)| *tag);
        match expected {
            Some(module_tag) => assert_eq!(tag, module_tag, "{name}"),
            None => assert!(
                operation.required_modules().is_empty()
                    && !module_tags.iter().any(|(_, t)| *t == tag),
                "{name}"
            ),
        }
    }
    Ok(())
}

#[test]
fn canonical_routes_match_openapi_and_wire_schemas() -> Result<(), Box<dyn std::error::Error>> {
    let manifest: Value = serde_json::from_str(include_str!("../protocol/routes.json"))?;
    let contract: Value =
        serde_json::from_str(include_str!("../../../docs/contracts/core-openapi.json"))?;
    let protocol = Protocol::load().map_err(|e| e.code.to_owned())?;
    let mut actual = std::collections::BTreeSet::new();
    for entry in manifest.as_array().ok_or("routes")? {
        let path = entry["path"].as_str().ok_or("path")?;
        let method = entry["method"].as_str().ok_or("method")?;
        assert!(actual.insert((path.to_owned(), method.to_owned())));
        let operation = &contract["paths"][path][method];
        assert!(
            operation.is_object(),
            "Undocumented operation: {method} {path}"
        );
        let schema = entry["response"].as_str().ok_or("response")?;
        assert!(protocol.metadata["schemas"][schema].is_object());
        if let Some(input) = entry["input"].as_str() {
            assert!(protocol.metadata["schemas"][input].is_object());
            assert_eq!(
                operation["requestBody"]["content"]["application/json"]["schema"]["$ref"],
                format!("#/components/schemas/{input}")
            );
        }
        assert_eq!(
            operation["security"].as_array().is_some_and(Vec::is_empty),
            entry["public"].as_bool().ok_or("public")?
        );
    }
    let expected = contract["paths"]
        .as_object()
        .ok_or("paths")?
        .iter()
        .flat_map(|(path, methods)| {
            methods.as_object().into_iter().flat_map(move |methods| {
                methods
                    .keys()
                    .map(move |method| (path.clone(), method.clone()))
            })
        })
        .collect();
    assert_eq!(actual, expected);
    Ok(())
}

#[test]
fn error_mapping_preserves_upstream_rejections_without_details() {
    use axum::response::IntoResponse;
    for code in 400..500 {
        let error = crate::error::Error::new(code, "IDENTITY_REQUEST_REJECTED");
        assert_eq!(error.into_response().status().as_u16(), code);
    }
}

#[tokio::test]
async fn logout_removal_cookies_are_scoped_and_normalized_without_weakening_sessions()
-> Result<(), Box<dyn std::error::Error>> {
    use axum::{
        Router,
        extract::State,
        http::{HeaderValue, StatusCode, header},
        response::IntoResponse,
        routing::{get, post},
    };
    use std::{collections::VecDeque, sync::Arc};
    type Replies = Arc<tokio::sync::Mutex<VecDeque<&'static str>>>;
    async fn reply(State(queue): State<Replies>) -> axum::response::Response {
        let cookie = queue.lock().await.pop_front().unwrap_or("");
        let mut response = StatusCode::NO_CONTENT.into_response();
        if let Ok(value) = HeaderValue::from_str(cookie) {
            response.headers_mut().insert(header::SET_COOKIE, value);
        }
        response
    }
    let queue = Arc::new(tokio::sync::Mutex::new(VecDeque::from([
        "scalengi_session=; Path=/; Max-Age=0; Expires=Fri, 10 Oct 2025 12:42:18 GMT",
        "__Host-scalengi_session=; Path=/; Max-Age=0",
        "scalengi_session=credential=; Path=/; Max-Age=0",
        "scalengi_session=; Path=/; Max-Age=0; Domain=example.invalid",
        "scalengi_session=; Path=/; Max-Age=0",
    ])));
    let app = Router::new()
        .route("/api/auth/logout", post(reply))
        .route("/api/auth/me", get(reply))
        .with_state(queue);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let protocol = Arc::new(Protocol::load().map_err(|e| e.code.to_owned())?);
    for secure in [false, true] {
        let identity =
            Identity::new(&url, secure, protocol.clone()).map_err(|e| e.code.to_owned())?;
        let result = identity
            .call("/api/auth/logout", "POST", "", "", "", None)
            .await
            .map_err(|e| e.code.to_owned())?;
        assert_eq!(result.status, 204);
        assert_eq!(
            result.cookies,
            vec![if secure {
                "__Host-scalengi_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure"
            } else {
                "scalengi_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"
            }]
        );
    }
    let identity = Identity::new(&url, false, protocol).map_err(|e| e.code.to_owned())?;
    for (method, path) in [
        ("POST", "/api/auth/logout"),
        ("POST", "/api/auth/logout"),
        ("GET", "/api/auth/me"),
    ] {
        assert_eq!(
            identity
                .call(path, method, "", "", "", None)
                .await
                .err()
                .map(|e| e.code),
            Some("UNSAFE_IDENTITY_COOKIE")
        );
    }
    task.abort();
    Ok(())
}

#[test]
fn modeling_pack_manifests_preserve_legacy_and_reject_unknown_versions()
-> Result<(), Box<dyn std::error::Error>> {
    let p = Protocol::load().map_err(|error| error.code.to_owned())?;
    let legacy = Value::Array(
        p.metadata["libraries"]
            .as_array()
            .ok_or("libraries")?
            .iter()
            .filter(|library| {
                ["core", "flowchart", "bpmn", "archimate"]
                    .contains(&library["id"].as_str().unwrap_or(""))
            })
            .cloned()
            .collect(),
    );
    assert!(p.accepts_libraries(&legacy));
    assert!(!p.accepts_libraries(&json!([])));
    assert!(!p.accepts_libraries(&json!([{"id":"core","version":"999.0.0"}])));
    assert!(!p.accepts_libraries(
        &json!([{"id":"core","version":"0.1.0"},{"id":"core","version":"0.1.0"}])
    ));
    let document = json!({"nodes":[{"shapeId":"organization:unit"}]});
    assert!(!p.declares_shapes(&legacy, &document));
    let extended = p
        .required_libraries(&legacy, &document)
        .map_err(|error| error.code.to_owned())?;
    assert!(p.declares_shapes(&extended, &document));
    Ok(())
}

#[test]
fn persisted_canonical_fingerprints_keep_previous_bytes() -> Result<(), Box<dyn std::error::Error>>
{
    let fixture: Value = serde_json::from_str(include_str!("../protocol/canonical-fixtures.json"))?;
    for case in fixture["cases"].as_array().ok_or("canonical cases")? {
        assert_eq!(
            serde_json_canonicalizer::to_string(&case["input"])?,
            case["canonical"].as_str().ok_or("canonical bytes")?
        );
        assert_eq!(
            crate::modules::documents::public::fingerprint(&case["input"])
                .map_err(|e| e.code.to_owned())?,
            case["sha256"].as_str().ok_or("canonical hash")?
        );
    }
    Ok(())
}
#[test]
fn attached_boundary_events() -> Result<(), Box<dyn std::error::Error>> {
    // Modeling alpha.23: a boundary event sits on its activity's outline.
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let node = |id: &str, shape: &str, x: f64, y: f64, w: f64| json!({"id":id,"shapeId":shape,"label":"","position":{"x":x,"y":y},"size":{"width":w,"height":if w > 50. {80.} else {36.}},"properties":{}});
    let mut boundary = node("b", "bpmn:boundary-timer", 82., 62., 36.);
    boundary["attachedToId"] = json!("t");
    let doc = |nodes: Vec<Value>| json!({"schemaVersion":1,"id":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","title":"Attachés","nodes":nodes,"edges":[]});
    let task = node("t", "bpmn:task", 0., 0., 200.);
    let valid = doc(vec![task.clone(), boundary.clone()]);
    modeling::validate(&valid, &p).map_err(|e| e.code().to_string())?;
    let issues = semantics::issues(&valid, &p).map_err(|e| e.code().to_string())?;
    assert!(
        issues.iter().all(|i| !i.starts_with("boundary-")),
        "{issues:?}"
    );
    // Off the outline, or without a host: a semantic issue, not a malformed document.
    let mut away = boundary.clone();
    away["position"] = json!({"x":82,"y":200});
    let off = doc(vec![task.clone(), away]);
    modeling::validate(&off, &p).map_err(|e| e.code().to_string())?;
    assert!(
        semantics::issues(&off, &p)
            .map_err(|e| e.code().to_string())?
            .contains("boundary-outline:b")
    );
    // Malformed: attached to itself, to a missing or attached host, to a non-host shape.
    for (key, value) in [
        ("attachedToId", json!("b")),
        ("attachedToId", json!("missing")),
    ] {
        let mut bad = boundary.clone();
        bad[key] = value;
        assert!(modeling::validate(&doc(vec![task.clone(), bad]), &p).is_err());
    }
    let mut second = node("c", "bpmn:boundary-timer", 0., 62., 36.);
    second["attachedToId"] = json!("b");
    assert!(modeling::validate(&doc(vec![task.clone(), boundary.clone(), second]), &p).is_err());
    let mut on_event = node("e", "bpmn:end-event", 0., 0., 36.);
    on_event["attachedToId"] = json!("t");
    assert!(modeling::validate(&doc(vec![task.clone(), on_event]), &p).is_err());
    // Transactions may set the host, and lock it with the attached shape.
    let free = doc(vec![
        task.clone(),
        node("b", "bpmn:boundary-timer", 82., 62., 36.),
    ]);
    let tx = json!({"protocolVersion":1,"id":"0b8f2d6a-1c3e-4f5a-8b7c-9d0e1f2a3b4c","documentId":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","baseRevision":0,"mutations":[{"type":"set","kind":"node","id":"b","path":["attachedToId"],"before":{"exists":false},"after":{"exists":true,"value":"t"}}]});
    let applied = modeling::apply(&free, 0, &tx, &p).map_err(|e| e.code().to_string())?;
    assert_eq!(applied["nodes"][1]["attachedToId"], "t");
    let mut ids = modeling::transaction_ids(&tx).map_err(|e| e.code().to_string())?;
    ids.sort();
    assert_eq!(ids, vec!["b".to_owned(), "t".to_owned()]);
    Ok(())
}
#[test]
fn expanded_sub_processes_and_vertical_pools() -> Result<(), Box<dyn std::error::Error>> {
    // Modeling alpha.23: an expanded sub-process holds its own flow;
    // a sequence flow never crosses its boundary. No new document field.
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let node = |id: &str, shape: &str, parent: Option<&str>| {
        let mut n = json!({"id":id,"shapeId":shape,"label":"","position":{"x":0,"y":0},"size":{"width":100,"height":80},"properties":{}});
        if let Some(parent) = parent {
            n["parentId"] = json!(parent);
        }
        n
    };
    let doc = |nodes: Vec<Value>, edges: Vec<Value>| json!({"schemaVersion":1,"id":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","title":"Conteneurs","nodes":nodes,"edges":edges});
    let edge = |a: &str, b: &str| json!({"id":format!("{a}-{b}"),"sourceNodeId":a,"targetNodeId":b,"kind":"default","label":"","properties":{}});
    let nodes = vec![
        node("pool", "bpmn:pool", None),
        node("sub", "bpmn:expanded-sub-process", Some("pool")),
        node("inner", "bpmn:expanded-sub-process", Some("sub")),
        node("a", "bpmn:task", Some("sub")),
        node("b", "bpmn:task", Some("inner")),
        node("c", "bpmn:task", Some("sub")),
        node("out", "bpmn:end-event", Some("pool")),
    ];
    let inside = doc(
        nodes.clone(),
        vec![edge("a", "c"), edge("a", "inner"), edge("sub", "out")],
    );
    modeling::validate(&inside, &p).map_err(|e| e.code().to_string())?;
    assert!(
        semantics::issues(&inside, &p)
            .map_err(|e| e.code().to_string())?
            .iter()
            .all(|i| !i.starts_with("sequence-"))
    );
    let crossing = doc(
        nodes.clone(),
        vec![edge("a", "out"), edge("a", "b"), edge("sub", "a")],
    );
    let issues = semantics::issues(&crossing, &p).map_err(|e| e.code().to_string())?;
    for key in [
        "sequence-subprocess:a-out",
        "sequence-subprocess:a-b",
        "sequence-subprocess:sub-a",
    ] {
        assert!(issues.contains(key), "{key} {issues:?}");
    }
    // A collapsed sub-process holds nothing.
    let collapsed = doc(
        vec![
            node("sub", "bpmn:sub-process", None),
            node("a", "bpmn:task", Some("sub")),
        ],
        vec![],
    );
    assert!(modeling::validate(&collapsed, &p).is_err());
    // A vertical pool is the same document with a property.
    let mut pool = node("pool", "bpmn:pool", None);
    pool["properties"] = json!({"bpmn:isHorizontal": false});
    let vertical = doc(
        vec![
            pool,
            node("l1", "bpmn:lane", Some("pool")),
            node("l2", "bpmn:lane", Some("pool")),
        ],
        vec![],
    );
    modeling::validate(&vertical, &p).map_err(|e| e.code().to_string())?;
    Ok(())
}
#[test]
fn flexible_link_routes() -> Result<(), Box<dyn std::error::Error>> {
    // Modeling alpha.21: precise link ends and bend points, validated on read and write.
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let node = |id: &str, x: f64| json!({"id":id,"shapeId":"core:activity","label":"","position":{"x":x,"y":0},"size":{"width":200,"height":100},"properties":{}});
    let document = json!({"schemaVersion":1,"id":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","title":"Liens","nodes":[node("a",0.),node("b",400.)],"edges":[{"id":"e","sourceNodeId":"a","targetNodeId":"b","sourcePort":"right","kind":"default","label":"","properties":{}}]});
    modeling::validate(&document, &p).map_err(|e| e.code().to_string())?;
    let tx = |mutations: Value| json!({"protocolVersion":1,"id":"0b8f2d6a-1c3e-4f5a-8b7c-9d0e1f2a3b4c","documentId":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","baseRevision":0,"mutations":mutations});
    let set = |path: &str, before: Value, after: Value| json!({"type":"set","kind":"edge","id":"e","path":[path],"before":before,"after":after});
    let applied = modeling::apply(
        &document,
        0,
        &tx(json!([
            set(
                "sourcePort",
                json!({"exists":true,"value":"right"}),
                json!({"exists":false})
            ),
            set(
                "sourceAnchor",
                json!({"exists":false}),
                json!({"exists":true,"value":{"x":1,"y":0.25}})
            ),
            set(
                "waypoints",
                json!({"exists":false}),
                json!({"exists":true,"value":[{"x":300,"y":25},{"x":300,"y":50}]})
            ),
        ])),
        &p,
    )
    .map_err(|e| e.code().to_string())?;
    let edge = &applied["edges"][0];
    assert_eq!(edge["sourceAnchor"], json!({"x":1,"y":0.25}));
    assert_eq!(edge["waypoints"].as_array().map(Vec::len), Some(2));
    assert!(edge.get("sourcePort").is_none());
    for bad in [
        set(
            "targetAnchor",
            json!({"exists":false}),
            json!({"exists":true,"value":{"x":1.5,"y":0}}),
        ),
        set(
            "targetAnchor",
            json!({"exists":false}),
            json!({"exists":true,"value":{"x":0,"y":0,"z":0}}),
        ),
        set(
            "waypoints",
            json!({"exists":false}),
            json!({"exists":true,"value":[{"x":"1","y":2}]}),
        ),
        set(
            "waypoints",
            json!({"exists":false}),
            json!({"exists":true,"value":vec![json!({"x":0,"y":0}); 65]}),
        ),
    ] {
        assert!(modeling::apply(&document, 0, &tx(json!([bad])), &p).is_err());
    }
    Ok(())
}
#[test]
fn movable_label_positions() -> Result<(), Box<dyn std::error::Error>> {
    // Modeling 1.0.0: moved shape texts and link texts.
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let node = |id: &str, x: f64| json!({"id":id,"shapeId":"core:activity","label":"","position":{"x":x,"y":0},"size":{"width":200,"height":100},"properties":{}});
    let mut moved = node("a", 0.);
    moved["labelOffset"] = json!({"x":12,"y":-30});
    let document = json!({"schemaVersion":1,"id":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","title":"Textes","nodes":[moved,node("b",400.)],"edges":[{"id":"e","sourceNodeId":"a","targetNodeId":"b","kind":"default","label":"oui","labelPosition":{"along":"end","beside":true,"offset":{"x":4,"y":8}},"properties":{}}]});
    modeling::validate(&document, &p).map_err(|e| e.code().to_string())?;
    let tx = |mutations: Value| json!({"protocolVersion":1,"id":"0b8f2d6a-1c3e-4f5a-8b7c-9d0e1f2a3b4c","documentId":"7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b","baseRevision":0,"mutations":mutations});
    let set = |kind: &str, id: &str, path: &str, before: Value, after: Value| json!({"type":"set","kind":kind,"id":id,"path":[path],"before":before,"after":after});
    let applied = modeling::apply(
        &document,
        0,
        &tx(json!([
            set(
                "node",
                "a",
                "labelOffset",
                json!({"exists":true,"value":{"x":12,"y":-30}}),
                json!({"exists":false})
            ),
            set(
                "node",
                "b",
                "labelOffset",
                json!({"exists":false}),
                json!({"exists":true,"value":{"x":-2000,"y":2000}})
            ),
            set(
                "edge",
                "e",
                "labelPosition",
                json!({"exists":true,"value":{"along":"end","beside":true,"offset":{"x":4,"y":8}}}),
                json!({"exists":true,"value":{"along":"start","beside":false}})
            ),
        ])),
        &p,
    )
    .map_err(|e| e.code().to_string())?;
    assert!(applied["nodes"][0].get("labelOffset").is_none());
    assert_eq!(
        applied["nodes"][1]["labelOffset"],
        json!({"x":-2000,"y":2000})
    );
    assert_eq!(
        applied["edges"][0]["labelPosition"],
        json!({"along":"start","beside":false})
    );
    for (kind, id, path, value) in [
        ("node", "b", "labelOffset", json!({"x":2001,"y":0})),
        ("node", "b", "labelOffset", json!({"x":0,"y":0,"z":0})),
        (
            "node",
            "b",
            "labelPosition",
            json!({"along":"end","beside":true}),
        ),
        ("edge", "e", "labelOffset", json!({"x":0,"y":0})),
        (
            "edge",
            "e",
            "labelPosition",
            json!({"along":"left","beside":true}),
        ),
        ("edge", "e", "labelPosition", json!({"along":"end"})),
        (
            "edge",
            "e",
            "labelPosition",
            json!({"along":"end","beside":"yes"}),
        ),
        (
            "edge",
            "e",
            "labelPosition",
            json!({"along":"end","beside":true,"offset":{"x":0,"y":2500}}),
        ),
        (
            "edge",
            "e",
            "labelPosition",
            json!({"along":"end","beside":true,"angle":3}),
        ),
    ] {
        let mut bad = document.clone();
        let list = if kind == "node" { "nodes" } else { "edges" };
        let element = bad[list]
            .as_array_mut()
            .and_then(|a| a.iter_mut().find(|e| e["id"] == id))
            .ok_or("element")?;
        element[path] = value;
        assert!(modeling::validate(&bad, &p).is_err(), "{kind} {path}");
    }
    Ok(())
}
#[test]
fn modeling_guidance_turns_notation_rules_off_per_library() -> Result<(), Box<dyn std::error::Error>>
{
    // Each library's notation rules follow the organization's guidance.
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let id = "7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b";
    let node = |key: &str, shape: &str, y: f64| json!({"id":key,"shapeId":shape,"label":key,"position":{"x":0,"y":y},"size":{"width":60,"height":60},"properties":{}});
    let doc = json!({"schemaVersion":1,"id":id,"title":"Guidance","nodes":[
        node("s1", "grafcet:step", 0.), node("s2", "grafcet:step", 200.),
        node("c1", "uml:class", 400.), node("c2", "uml:interface", 600.),
    ],"edges":[]});
    let edge = |key: &str, a: &str, b: &str, props: Value| json!({"type":"add","kind":"edge","element":{"id":key,"sourceNodeId":a,"targetNodeId":b,"kind":"default","label":"","properties":props}});
    let tx = |m: Value| json!({"protocolVersion":1,"id":"0b8f2d6a-1c3e-4f5a-8b7c-9d0e1f2a3b4c","documentId":id,"baseRevision":0,"mutations":[m]});
    // Two GRAFCET steps without a transition; a UML generalization across kinds.
    let step_step = tx(edge("e1", "s1", "s2", json!({})));
    let generalization = tx(edge(
        "e2",
        "c1",
        "c2",
        json!({"uml:relationship":"Generalization"}),
    ));
    let off = semantics::Guidance::from_settings(&json!({}));
    let grafcet_only = semantics::Guidance::from_settings(&json!({"grafcet":true}));
    assert!(modeling::apply(&doc, 0, &step_step, &p).is_err());
    assert!(modeling::apply(&doc, 0, &generalization, &p).is_err());
    modeling::apply_with(&doc, 0, &step_step, &p, off).map_err(|e| e.code().to_string())?;
    modeling::apply_with(&doc, 0, &generalization, &p, off).map_err(|e| e.code().to_string())?;
    assert!(modeling::apply_with(&doc, 0, &step_step, &p, grafcet_only).is_err());
    modeling::apply_with(&doc, 0, &generalization, &p, grafcet_only)
        .map_err(|e| e.code().to_string())?;
    // Structure stays mandatory: a link to a missing shape is refused either way.
    assert!(
        modeling::apply_with(&doc, 0, &tx(edge("e3", "s1", "nope", json!({}))), &p, off).is_err()
    );
    Ok(())
}
#[test]
fn responsibility_mode_offers_its_subject_types() {
    use crate::modules::organization::public::subject_types_of;
    // (users, functions) offered for new assignments.
    assert_eq!(subject_types_of(Some("functions")), (false, true));
    assert_eq!(subject_types_of(Some("users")), (true, false));
    assert_eq!(subject_types_of(Some("both")), (true, true));
    // An unreadable value keeps the historical behavior: both.
    assert_eq!(subject_types_of(None), (true, true));
}
#[test]
fn diagram_placement_stays_within_five_levels() {
    use crate::modules::catalog::public::placement_fits;
    // (depth of the new parent, height of the moved branch).
    assert!(placement_fits(1, 1));
    assert!(placement_fits(4, 1));
    assert!(placement_fits(2, 3));
    assert!(!placement_fits(5, 1));
    assert!(!placement_fits(3, 3));
}
#[test]
fn sibling_order_keeps_unreadable_siblings_in_place() {
    use crate::modules::catalog::public::sibling_order;
    let [m, a, b, h, c] = [1u128, 2, 3, 4, 5].map(uuid::Uuid::from_u128);
    // Readable a, b, c around a hidden h.
    let siblings = [(a, true), (b, true), (h, false), (c, true)];
    assert_eq!(sibling_order(m, siblings, 0), vec![m, a, b, h, c]);
    assert_eq!(sibling_order(m, siblings, 2), vec![a, b, h, m, c]);
    assert_eq!(sibling_order(m, siblings, 3), vec![a, b, h, c, m]);
    assert_eq!(sibling_order(m, siblings, 99), vec![a, b, h, c, m]);
}
#[test]
fn release_versions_compare_like_published_tags() {
    use crate::domain::releases::{Version, newer};
    // A newer release is announced, never the same or an older one.
    assert!(newer("0.1.1", "0.2.0"));
    assert!(newer("0.1.1", "v0.1.2"));
    assert!(newer("0.9.9", "1.0.0"));
    assert!(newer("0.1.10", "0.1.11"));
    assert!(!newer("0.1.10", "0.1.9"));
    assert!(!newer("0.1.1", "v0.1.1"));
    assert!(!newer("1.0.0", "0.9.9"));
    // A pre-release precedes its release.
    assert!(newer("1.0.0-rc.2", "1.0.0"));
    assert!(!newer("1.0.0", "1.0.0-rc.9"));
    assert!(newer("1.0.0-rc.2", "1.0.0-rc.10"));
    assert!(newer("1.0.0-alpha.9", "1.0.0-beta.1"));
    assert!(
        Version::parse("v1.0.0-rc.1").is_some_and(|v| v.is_prerelease())
            && Version::parse("1.0.0").is_some_and(|v| !v.is_prerelease())
    );
    // Unreadable tags announce nothing.
    for tag in [
        "",
        "latest",
        "1.0",
        "1.0.0.0",
        "01.0.0",
        "1.0.0+build",
        "1.0.0-",
        "1.0.0-a..b",
        "x1.0.0",
    ] {
        assert!(Version::parse(tag).is_none(), "{tag}");
        assert!(!newer("0.1.1", tag), "{tag}");
    }
    assert!(!newer("unknown", "9.9.9"));
    // Only plain releases are announced, without the tag prefix.
    use crate::application::releases::version_of;
    assert_eq!(version_of("v0.2.0").as_deref(), Some("0.2.0"));
    assert_eq!(version_of("v0.2.0-rc.1"), None);
    assert_eq!(version_of("nightly"), None);
}
#[test]
fn release_check_settings_are_validated_and_can_be_turned_off()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::config::Config;
    let parse = |pairs: &[(&str, &str)]| {
        let pairs: Vec<(String, String)> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        Config::parse(move |name| {
            pairs
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        })
    };
    // On by default with the public repository; off by default in tests.
    let defaults = parse(&[("NODE_ENV", "development")]).map_err(|e| e.code)?;
    let settings = defaults.releases.ok_or("release check on by default")?;
    assert_eq!(settings.repository, "Scalengi/scalengi");
    assert_eq!(settings.api.as_str(), "https://api.github.com/");
    assert_eq!(settings.interval.as_secs(), 12 * 3600);
    assert_eq!(
        settings.guide,
        "https://github.com/Scalengi/scalengi/blob/main/docs/operations/upgrade.md"
    );
    assert!(
        parse(&[("NODE_ENV", "test")])
            .map_err(|e| e.code)?
            .releases
            .is_none()
    );
    assert!(
        parse(&[("SCALENGI_UPDATE_CHECK", "false")])
            .map_err(|e| e.code)?
            .releases
            .is_none()
    );
    let custom = parse(&[
        ("NODE_ENV", "test"),
        ("SCALENGI_UPDATE_CHECK", "true"),
        ("SCALENGI_UPDATE_REPOSITORY", "acme/ea-tool"),
        ("SCALENGI_UPDATE_API_URL", "http://127.0.0.1:9"),
        ("SCALENGI_UPDATE_CHECK_HOURS", "24"),
    ])
    .map_err(|e| e.code)?
    .releases
    .ok_or("turned on")?;
    assert_eq!(custom.repository, "acme/ea-tool");
    assert_eq!(custom.interval.as_secs(), 24 * 3600);
    for invalid in [
        &[("SCALENGI_UPDATE_CHECK", "yes")][..],
        &[("SCALENGI_UPDATE_REPOSITORY", "acme")],
        &[("SCALENGI_UPDATE_REPOSITORY", "acme/../x")],
        &[("SCALENGI_UPDATE_REPOSITORY", "acme/a b")],
        &[("SCALENGI_UPDATE_API_URL", "ftp://example.com")],
        &[("SCALENGI_UPDATE_API_URL", "https://example.com/repos?x=1")],
        &[("SCALENGI_UPDATE_API_URL", "https://user:secret@example.com")],
        &[("SCALENGI_UPDATE_CHECK_HOURS", "0")],
        &[("SCALENGI_UPDATE_CHECK_HOURS", "169")],
        &[("SCALENGI_UPDATE_GUIDE_URL", "javascript:alert(1)")],
        // Production only reaches HTTPS.
        &[
            ("NODE_ENV", "production"),
            ("SCALENGI_UPDATE_API_URL", "http://example.com"),
        ],
    ] {
        assert!(parse(invalid).is_err(), "{invalid:?}");
    }
    Ok(())
}
#[test]
fn release_answers_keep_only_tag_and_notes() -> Result<(), Box<dyn std::error::Error>> {
    use crate::infrastructure::releases::ReleaseSource;
    let release = ReleaseSource::read(
        &json!({
            "tag_name": "v0.2.0",
            "html_url": "https://github.com/Scalengi/scalengi/releases/tag/v0.2.0",
            "draft": false,
            "prerelease": false,
            "body": "Notes",
            "author": {"login": "someone"}
        }),
        true,
    )
    .map_err(|e| e.code)?;
    assert_eq!(release.tag, "v0.2.0");
    assert_eq!(
        release.notes,
        "https://github.com/Scalengi/scalengi/releases/tag/v0.2.0"
    );
    for refused in [
        json!({"tag_name": "v0.2.0", "html_url": "https://x.test/r", "draft": true}),
        json!({"tag_name": "v0.2.0", "html_url": "https://x.test/r", "prerelease": true}),
        json!({"tag_name": "v0.2.0", "html_url": "javascript:alert(1)"}),
        json!({"tag_name": "v0.2.0", "html_url": "http://x.test/r"}),
        json!({"html_url": "https://x.test/r"}),
    ] {
        assert!(ReleaseSource::read(&refused, true).is_err(), "{refused}");
    }
    Ok(())
}
#[test]
fn release_notifications_disappear_once_installed() -> Result<(), Box<dyn std::error::Error>> {
    use crate::application::releases::Releases;
    let releases = Releases::with_installed("0.2.0", None, false).map_err(|e| e.code)?;
    let notice = |version: &str| json!({"kind": "release.available", "data": {"version": version}});
    assert!(releases.current(&notice("0.3.0")));
    assert!(!releases.current(&notice("0.2.0")));
    assert!(!releases.current(&notice("0.1.9")));
    assert!(!releases.current(&json!({"kind": "release.available", "data": {}})));
    // Other kinds are not concerned.
    assert!(releases.current(&json!({"kind": "other.kind", "data": {}})));
    let status = releases.status();
    assert_eq!(status["installed"], "0.2.0");
    assert_eq!(status["checks"], "disabled");
    assert_eq!(status["latest"], Value::Null);
    assert_eq!(status["updateAvailable"], false);
    Ok(())
}
#[test]
fn nesting_is_bounded_and_element_walks_do_not_scan() -> Result<(), Box<dyn std::error::Error>> {
    // A chain of nested containers made every read cost the number of
    // nodes times the depth. Nesting is bounded, and the walks use positions and parents
    // computed once.
    let p = Protocol::load().map_err(|e| e.code.to_string())?;
    let node = |id: String, shape: &str, parent: Option<String>| {
        let mut n = json!({"id":id,"shapeId":shape,"label":"","position":{"x":0,"y":0},"size":{"width":200,"height":128},"properties":{}});
        if let Some(parent) = parent {
            n["parentId"] = json!(parent);
        }
        n
    };
    let id = "7a9f1c1e-4a55-4b4f-9a43-0c1d2e3f4a5b";
    let doc = |nodes: Vec<Value>| json!({"schemaVersion":1,"id":id,"title":"Nid","nodes":nodes,"edges":[]});
    // `ancestors` containers above the deepest one.
    let chain = |ancestors: usize| {
        doc((0..=ancestors)
            .map(|i| {
                node(
                    format!("n{i}"),
                    "uml:package",
                    (i > 0).then(|| format!("n{}", i - 1)),
                )
            })
            .collect())
    };
    modeling::validate(&chain(modeling::MAX_NESTING), &p).map_err(|e| e.code().to_string())?;
    assert!(modeling::validate(&chain(modeling::MAX_NESTING + 1), &p).is_err());
    let mut cycle = chain(3);
    cycle["nodes"][0]["parentId"] = json!("n3");
    assert!(modeling::validate(&cycle, &p).is_err());
    // Thousands of nodes at the bound stay cheap to validate, in any order.
    let mut wide: Vec<Value> = (0..=modeling::MAX_NESTING)
        .map(|i| {
            node(
                format!("n{i}"),
                "uml:package",
                (i > 0).then(|| format!("n{}", i - 1)),
            )
        })
        .collect();
    wide.extend((0..9000).map(|i| {
        node(
            format!("c{i}"),
            "uml:class",
            Some(format!("n{}", modeling::MAX_NESTING - 1)),
        )
    }));
    wide.reverse();
    let wide = doc(wide);
    let started = std::time::Instant::now();
    modeling::validate(&wide, &p).map_err(|e| e.code().to_string())?;
    // The lock scope of a container: itself, what it holds, what holds it.
    let scope = modeling::scope(&wide, &[format!("n{}", modeling::MAX_NESTING - 1)])
        .map_err(|e| e.code().to_string())?;
    assert_eq!(scope.len(), 9000 + modeling::MAX_NESTING + 1);
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
    let small = chain(4);
    let mut expected: Vec<String> = (0..=4).map(|i| format!("n{i}")).collect();
    expected.sort();
    assert_eq!(
        modeling::scope(&small, &["n2".to_owned(), "absent".to_owned()])
            .map_err(|e| e.code().to_string())?,
        expected
    );
    assert_eq!(
        modeling::scope(&small, &["n4".to_owned()]).map_err(|e| e.code().to_string())?,
        expected
    );
    // Mutations after a removal still reach the right element, and an identifier in use
    // is still refused whichever list holds it.
    let flat = doc(vec![
        node("a".into(), "uml:class", None),
        node("b".into(), "uml:class", None),
        node("c".into(), "uml:class", None),
    ]);
    let tx = |mutations: Value| json!({"protocolVersion":1,"id":"0b8f2d6a-1c3e-4f5a-8b7c-9d0e1f2a3b4c","documentId":id,"baseRevision":0,"mutations":mutations});
    let label = |key: &str, after: &str| json!({"type":"set","kind":"node","id":key,"path":["label"],"before":{"exists":true,"value":""},"after":{"exists":true,"value":after}});
    let applied = modeling::apply(
        &flat,
        0,
        &tx(json!([
            {"type":"remove","kind":"node","element":flat["nodes"][0]},
            label("c", "troisième"),
            {"type":"add","kind":"node","element":node("d".into(), "uml:class", None)},
            label("b", "deuxième"),
        ])),
        &p,
    )
    .map_err(|e| e.code().to_string())?;
    let labels: Vec<(&str, &str)> = applied["nodes"]
        .as_array()
        .ok_or("nodes")?
        .iter()
        .map(|n| {
            (
                n["id"].as_str().unwrap_or(""),
                n["label"].as_str().unwrap_or(""),
            )
        })
        .collect();
    assert_eq!(
        labels,
        vec![("b", "deuxième"), ("c", "troisième"), ("d", "")]
    );
    let again =
        tx(json!([{"type":"add","kind":"node","element":node("b".into(), "uml:class", None)}]));
    assert!(modeling::apply(&flat, 0, &again, &p).is_err());
    let gone = tx(json!([
        {"type":"remove","kind":"node","element":flat["nodes"][0]},
        label("absent", "jamais là"),
    ]));
    assert!(modeling::apply(&flat, 0, &gone, &p).is_err());
    Ok(())
}

#[test]
fn a_fresh_instance_defaults_to_english() -> Result<(), Box<dyn std::error::Error>> {
    use crate::config::Config;
    let parse = |language: Option<&'static str>| {
        Config::parse(move |name| match name {
            "NODE_ENV" => Some("test".to_owned()),
            "SCALENGI_DEFAULT_LANGUAGE" => language.map(str::to_owned),
            _ => None,
        })
    };
    assert_eq!(parse(None).map_err(|e| e.code)?.default_locale, "en");
    assert_eq!(parse(Some("")).map_err(|e| e.code)?.default_locale, "en");
    assert_eq!(parse(Some("fr")).map_err(|e| e.code)?.default_locale, "fr");
    assert_eq!(
        parse(Some(" ES ")).map_err(|e| e.code)?.default_locale,
        "es"
    );
    assert_eq!(parse(Some("de")).map_err(|e| e.code)?.default_locale, "de");
    for invalid in ["it", "french", "fr-FR"] {
        assert!(parse(Some(invalid)).is_err(), "{invalid}");
    }
    Ok(())
}
