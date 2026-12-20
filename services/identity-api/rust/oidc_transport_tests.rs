use super::*;
use aws_lc_rs::{
    rand::SystemRandom,
    rsa::{KeyPair, KeySize, PublicKeyComponents},
    signature::{KeyPair as _, RSA_PKCS1_SHA256},
};
use serde_json::{Value, json};

struct Signer {
    key: KeyPair,
    jwk: Value,
}
impl Signer {
    fn new(kid: &str) -> Self {
        let key = KeyPair::generate(KeySize::Rsa2048).expect("ephemeral RSA key");
        let components: PublicKeyComponents<Vec<u8>> = key.public_key().into();
        let jwk = json!({"kty":"RSA","kid":kid,"alg":"RS256","use":"sig","n":URL_SAFE_NO_PAD.encode(components.n),"e":URL_SAFE_NO_PAD.encode(components.e)});
        Self { key, jwk }
    }
    fn token(&self, header: Value, claims: Value) -> String {
        let message = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).unwrap()),
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).unwrap())
        );
        let mut signature = vec![0; self.key.public_modulus_len()];
        self.key
            .sign(
                &RSA_PKCS1_SHA256,
                &SystemRandom::new(),
                message.as_bytes(),
                &mut signature,
            )
            .unwrap();
        format!("{message}.{}", URL_SAFE_NO_PAD.encode(signature))
    }
    fn keys(&self) -> JwkSet {
        serde_json::from_value(json!({"keys":[self.jwk]})).unwrap()
    }
}

fn claims() -> Value {
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let hash = Sha256::digest(b"access-token");
    json!({"iss":"https://id.example.com","sub":"subject-1","aud":"scalengi","iat":now,"exp":now+300,"nonce":"single-use-nonce","email":"member@example.com","email_verified":true,"at_hash":URL_SAFE_NO_PAD.encode(&hash[..16])})
}
fn header() -> Value {
    json!({"alg":"RS256","kid":"key-1"})
}
fn check(signer: &Signer, claims: Value) -> Result<IdClaims, String> {
    verify_token(
        &signer.token(header(), claims),
        &signer.keys(),
        "https://id.example.com",
        "scalengi",
        "single-use-nonce",
        "access-token",
    )
}

#[test]
fn entra_signed_token_must_belong_to_the_pinned_tenant() {
    let signer = Signer::new("key-1");
    let tenant = "11111111-1111-4111-8111-111111111111";
    let issuer = format!("https://login.microsoftonline.com/{tenant}/v2.0");
    let mut data = claims();
    data["iss"] = json!(issuer);
    data.as_object_mut().unwrap().remove("email_verified");
    let verify = |value| {
        verify_token(
            &signer.token(header(), value),
            &signer.keys(),
            &issuer,
            "scalengi",
            "single-use-nonce",
            "access-token",
        )
    };
    assert!(verify(data.clone()).is_err(), "missing tenant");
    data["tid"] = json!("22222222-2222-4222-8222-222222222222");
    assert!(
        verify(data.clone()).is_err(),
        "foreign tenant despite a valid signature"
    );
    data["tid"] = json!(tenant);
    assert!(verify(data).is_ok());
}

#[test]
fn random_nonce() -> String {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; 16];
    rng.fill(&mut bytes).unwrap();
    let mut out = String::with_capacity(32);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn contract_oidc_rs256_claims_and_attack_matrix() {
    let signer = Signer::new("key-1");
    let nonce = random_nonce();
    let mut base_claims = claims();
    base_claims["nonce"] = json!(nonce.clone());
    assert_eq!(check(&signer, base_claims).unwrap().sub, "subject-1");
    for (field, bad) in [
        ("iss", json!("https://attacker.example.com")),
        ("aud", json!("foreign-client")),
        ("aud", json!(["scalengi", "foreign-client"])),
        ("azp", json!("foreign-client")),
        ("nonce", json!("wrong-nonce")),
        ("sub", json!("")),
        ("at_hash", json!("wrong-hash")),
        (
            "exp",
            json!(time::OffsetDateTime::now_utc().unix_timestamp() - 60),
        ),
        (
            "iat",
            json!(time::OffsetDateTime::now_utc().unix_timestamp() + 60),
        ),
        (
            "nbf",
            json!(time::OffsetDateTime::now_utc().unix_timestamp() + 60),
        ),
    ] {
        let mut data = claims();
        data[field] = bad;
        assert!(check(&signer, data).is_err(), "must reject {field}");
    }
    for missing in ["iss", "sub", "aud", "exp", "iat", "nonce"] {
        let mut data = claims();
        data.as_object_mut().unwrap().remove(missing);
        assert!(check(&signer, data).is_err(), "required {missing}");
    }
    let mut no_hash = claims();
    no_hash.as_object_mut().unwrap().remove("at_hash");
    assert!(check(&signer, no_hash).is_ok(), "optional in code flow");
    for bad_header in [
        json!({"alg":"HS256","kid":"key-1"}),
        json!({"alg":"none"}),
        json!({"alg":"RS256","kid":"unknown"}),
        json!({"alg":"RS256","crit":["extension"]}),
        json!({"alg":"RS256","b64":false}),
        json!({"alg":"RS256","typ":"at+jwt"}),
    ] {
        let loop_nonce = random_nonce();
        let mut loop_claims = claims();
        loop_claims["nonce"] = json!(loop_nonce.clone());
        assert!(
            verify_token(
                &signer.token(bad_header, loop_claims),
                &signer.keys(),
                "https://id.example.com",
                "scalengi",
                loop_nonce.as_str(),
                "access-token"
            )
            .is_err()
        );
    }
    let forgery_nonce = random_nonce();
    let mut forgery_claims = claims();
    forgery_claims["nonce"] = json!(forgery_nonce.clone());
    let forgery = Signer::new("key-1").token(header(), forgery_claims);
    assert!(
        verify_token(
            &forgery,
            &signer.keys(),
            "https://id.example.com",
            "scalengi",
            forgery_nonce.as_str(),
            "access-token"
        )
        .is_err()
    );
    for (field, value) in [
        ("use", json!("enc")),
        ("alg", json!("RS512")),
        ("key_ops", json!(["sign"])),
    ] {
        let mut key = signer.jwk.clone();
        key[field] = value;
        let keys = serde_json::from_value(json!({"keys":[key]})).unwrap();
        let loop_nonce = random_nonce();
        let mut loop_claims = claims();
        loop_claims["nonce"] = json!(loop_nonce.clone());
        assert!(
            verify_token(
                &signer.token(header(), loop_claims),
                &keys,
                "https://id.example.com",
                "scalengi",
                loop_nonce.as_str(),
                "access-token"
            )
            .is_err()
        );
    }
    let keys = serde_json::from_value(json!({"keys":[signer.jwk,signer.jwk]})).unwrap();
    let dup_nonce = random_nonce();
    let mut dup_claims = claims();
    dup_claims["nonce"] = json!(dup_nonce.clone());
    assert!(
        verify_token(
            &signer.token(header(), dup_claims),
            &keys,
            "https://id.example.com",
            "scalengi",
            dup_nonce.as_str(),
            "access-token"
        )
        .is_err()
    );
}

#[derive(Clone)]
struct ProviderState {
    issuer: String,
    keys: std::sync::Arc<std::sync::Mutex<Value>>,
    exchange: std::sync::Arc<std::sync::Mutex<(String, String, String)>>,
    expected_auth: String,
    metadata: std::sync::Arc<std::sync::Mutex<Value>>,
}
async fn provider(
    config: &mut OidcConfig,
    signer: &Signer,
) -> (ProviderState, tokio::task::JoinHandle<()>) {
    use axum::{
        Json, Router,
        extract::State,
        routing::{get, post},
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    config.issuer_url = format!("http://{}", listener.local_addr().unwrap());
    let state = ProviderState {
        issuer: config.issuer_url.clone(),
        keys: std::sync::Arc::new(std::sync::Mutex::new(json!({"keys":[signer.jwk]}))),
        exchange: Default::default(),
        expected_auth: format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD
                .encode(format!("{}:{}", config.client_id, config.client_secret))
        ),
        metadata: Default::default(),
    };
    *state.metadata.lock().unwrap() = json!({"issuer":state.issuer,"authorization_endpoint":format!("{}/authorize",state.issuer),"token_endpoint":format!("{}/token",state.issuer),"jwks_uri":format!("{}/jwks",state.issuer),"response_types_supported":["code"],"id_token_signing_alg_values_supported":["RS256"]});
    let router = Router::new()
        .route("/.well-known/openid-configuration", get(|State(s): State<ProviderState>| async move { Json(s.metadata.lock().unwrap().clone()) }))
        .route("/jwks", get(|State(s): State<ProviderState>| async move { Json(s.keys.lock().unwrap().clone()) }))
        .route("/token", post(|State(s): State<ProviderState>, headers: axum::http::HeaderMap, body: String| async move {
            let form: std::collections::HashMap<String,String> = reqwest::Url::parse(&format!("http://localhost/?{body}")).unwrap().query_pairs().into_owned().collect();
            assert_eq!(headers["authorization"], s.expected_auth);
            let (token, challenge, expected_redirect) = s.exchange.lock().unwrap().clone();
            assert_eq!(form["grant_type"], "authorization_code");
            assert_eq!(form["code"], "single-use-code");
            assert_eq!(form["redirect_uri"], expected_redirect);
            assert_eq!(URL_SAFE_NO_PAD.encode(Sha256::digest(form["code_verifier"].as_bytes())), challenge);
            Json(json!({"id_token":token,"access_token":"access-token","token_type":"Bearer","expires_in":300}))
        }))
        .with_state(state.clone());
    let handle = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    (state, handle)
}
fn config() -> OidcConfig {
    OidcConfig {
        issuer_url: "http://127.0.0.1".into(),
        client_id: "scalengi".into(),
        client_secret: crate::security::random_token(),
        redirect_url: "http://localhost/api/auth/oidc/callback".into(),
        provider_name: "Ephemeral IdP".into(),
        allowed_domains: vec!["example.com".into()],
        allow_any_domain: false,
        jit_provisioning: true,
        local_login_enabled: true,
        require_verified_email: true,
        bootstrap_admin_email: Some("admin@example.com".into()),
        end_session_url: None,
    }
}

#[tokio::test]
async fn contract_oidc_discovery_exchange_rotation_and_network_refusals() {
    use oauth2::{AuthorizationCode, PkceCodeChallenge, PkceCodeVerifier, TokenResponse};
    let mut config = config();
    let signer = Signer::new("key-1");
    let (provider, handle) = provider(&mut config, &signer).await;
    let transport = OidcTransport::discover(&config).await.unwrap();
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let mut data = claims();
    data["iss"] = json!(config.issuer_url);
    *provider.exchange.lock().unwrap() = (
        signer.token(header(), data.clone()),
        challenge.as_str().into(),
        config.redirect_url.clone(),
    );
    let response = transport
        .client
        .exchange_code(AuthorizationCode::new("single-use-code".into()))
        .set_pkce_verifier(PkceCodeVerifier::new(verifier.secret().clone()))
        .request_async(&transport)
        .await
        .unwrap();
    assert!(
        transport
            .verify(
                response.extra_fields().id_token.as_deref().unwrap(),
                "single-use-nonce",
                response.access_token().secret()
            )
            .await
            .is_ok()
    );
    let rotated = Signer::new("rotated-key");
    *provider.keys.lock().unwrap() = json!({"keys":[rotated.jwk]});
    let token = rotated.token(json!({"alg":"RS256","kid":"rotated-key"}), data.clone());
    assert!(
        transport
            .verify(&token, "single-use-nonce", "access-token")
            .await
            .is_ok()
    );
    assert!(
        transport
            .verify(
                &signer.token(header(), data),
                "single-use-nonce",
                "access-token"
            )
            .await
            .is_err()
    );
    assert!(
        transport
            .verify(&"x".repeat(MAX_ID_TOKEN_BYTES + 1), "nonce", "access")
            .await
            .is_err()
    );
    provider.metadata.lock().unwrap()["issuer"] = json!("https://attacker.example.com");
    assert!(OidcTransport::discover(&config).await.is_err());
    provider.metadata.lock().unwrap()["issuer"] = json!(config.issuer_url);
    provider.metadata.lock().unwrap()["token_endpoint"] = json!("http://remote.example.com/token");
    assert!(OidcTransport::discover(&config).await.is_err());
    provider.metadata.lock().unwrap()["token_endpoint"] =
        json!(format!("{}/token", config.issuer_url));
    provider.metadata.lock().unwrap()["padding"] = json!("x".repeat(MAX_RESPONSE_BYTES));
    assert!(OidcTransport::discover(&config).await.is_err());
    handle.abort();
    // Redirects and chunked oversized responses are refused, including absent Content-Length.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = axum::Router::new()
        .route(
            "/redirect",
            axum::routing::get(|| async {
                axum::response::Redirect::temporary("http://127.0.0.1:1/forbidden")
            }),
        )
        .route(
            "/oversized",
            axum::routing::get(|| async { "x".repeat(MAX_RESPONSE_BYTES + 1) }),
        );
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    assert!(
        get_json::<Value>(&transport.http_client, &format!("{url}/redirect"))
            .await
            .is_err()
    );
    assert!(
        get_json::<Value>(&transport.http_client, &format!("{url}/oversized"))
            .await
            .is_err()
    );
    server.abort();
    // Exercise the streaming bound without Content-Length; do not only test its fast path.
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        // Consume the HTTP request before closing the socket: otherwise TCP may reset unread
        // input and make the client observe a read error instead of the size-limit rejection.
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            socket.read_exact(&mut byte).await.unwrap();
            request.push(byte[0]);
            assert!(request.len() < 64 * 1024);
        }
        let body = "x".repeat(MAX_RESPONSE_BYTES + 1);
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{body}\r\n0\r\n\r\n",
            body.len()
        );
        let _ = socket.write_all(response.as_bytes()).await;
    });
    let error = get_json::<Value>(&transport.http_client, &url)
        .await
        .unwrap_err();
    assert_eq!(error, "réponse OIDC trop volumineuse");
    server.await.unwrap();
}

#[tokio::test]
#[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
async fn oidc_real_callback_creates_distinct_accounts_and_rejects_replay() {
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let mut config = config();
    let signer = Signer::new("key-1");
    let (provider, handle) = provider(&mut config, &signer).await;
    let service = crate::oidc::OidcService::discover(config.clone())
        .await
        .unwrap();
    let database_url = crate::db::test_database().await;
    let pool = crate::db::test_connect(&database_url).await.unwrap();
    let state = crate::state::AppState {
        pool: pool.clone(),
        oidc: std::sync::Arc::new(tokio::sync::RwLock::new(Some(std::sync::Arc::new(service)))),
        registration: Default::default(),
        config: std::sync::Arc::new(crate::config::Config {
            bind: "127.0.0.1:0".parse().unwrap(),
            database_url,
            allowed_origins: vec!["http://localhost:3000".into()],
            cookie_secure: false,
            session_lifetime_seconds: 3600,
            oidc: Some(config.clone()),
            oidc_client_secret: Some(config.client_secret.clone()),
            installation_profile: crate::config::InstallationProfile::Standard,
            installation_profile_explicit: false,
            bootstrap_token: Some(crate::config::TEST_BOOTSTRAP_TOKEN.into()),
        }),
    };
    let router = crate::app(state).await.unwrap();
    let mut ids = Vec::new();
    for (email, subject, role, invalid) in [
        ("admin@example.com", "admin-sub", "admin", false),
        ("member@example.com", "member-sub", "member", false),
        ("attack@example.com", "attack-sub", "member", true),
    ] {
        let start = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/auth/oidc/start?returnTo=%2Faccount")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let cookie = start.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let url = reqwest::Url::parse(start.headers()["location"].to_str().unwrap()).unwrap();
        let params: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(params["code_challenge_method"], "S256");
        assert!(params["scope"].split(' ').any(|s| s == "openid"));
        let mut data = claims();
        data["iss"] = json!(config.issuer_url);
        data["sub"] = json!(subject);
        data["email"] = json!(email);
        data["nonce"] = json!(if invalid {
            "wrong-nonce"
        } else {
            &params["nonce"]
        });
        *provider.exchange.lock().unwrap() = (
            signer.token(header(), data),
            params["code_challenge"].clone(),
            config.redirect_url.clone(),
        );
        let callback_uri = format!(
            "/api/auth/oidc/callback?code=single-use-code&state={}",
            params["state"]
        );
        let callback = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&callback_uri)
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        if invalid {
            assert!(
                callback.headers()["location"]
                    .to_str()
                    .unwrap()
                    .contains("oidc_token_invalid")
            );
        } else {
            assert_eq!(callback.headers()["location"], "/account");
            let authenticated_cookie = callback.headers()["set-cookie"]
                .to_str()
                .unwrap()
                .split(';')
                .next()
                .unwrap();
            assert_ne!(authenticated_cookie, cookie, "rotate session after SSO");
            let me = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/auth/me")
                        .header("cookie", authenticated_cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(me.status(), 200);
            let me: Value =
                serde_json::from_slice(&me.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(me["user"]["email"], email);
            assert_eq!(me["user"]["role"], role);
            ids.push(me["user"]["id"].clone());
        }
        let replay = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(callback_uri)
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            replay.headers()["location"]
                .to_str()
                .unwrap()
                .contains("oidc_flow_missing")
        );
    }
    assert_ne!(ids[0], ids[1]);
    assert_eq!(
        crate::postgres::query_scalar::<_, i64>("SELECT COUNT(*) FROM users")
            .fetch_one(&pool)
            .await
            .unwrap(),
        2
    );
    handle.abort();
}
