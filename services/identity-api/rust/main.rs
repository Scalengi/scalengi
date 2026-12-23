#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

mod admin;
mod auth;
mod backend;
mod config;
mod cookie_policy;
mod create_admin;
mod db;
mod devices;
mod error;
mod installation;
mod integrity;
mod journal;
mod journal_api;
mod migrate;
mod models;
mod observability;
mod oidc;
mod oidc_refresh;
mod oidc_transport;
mod postgres;
mod second_factor;
mod security;
mod session;
mod session_age;
mod session_store;
mod state;

use std::sync::Arc;

use crate::session_store::PostgresStore;
use axum::{
    Router,
    http::{HeaderValue, Method, header},
    routing::{delete, get, patch, post},
};
use axum_login::AuthManagerLayerBuilder;
use backend::AuthBackend;
use config::{Config, DemoAdminConfig};
use state::AppState;
use time::Duration;
use tokio::sync::RwLock;
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    set_header::SetResponseHeaderLayer,
};
use tower_sessions::{
    Expiry, SessionManagerLayer, cookie::SameSite, session_store::ExpiredDeletion,
};
use zeroize::Zeroize;

#[tokio::main]
async fn main() {
    if std::env::args().nth(1).as_deref() == Some("--healthcheck") {
        std::process::exit(if healthcheck() { 0 } else { 1 });
    }
    if std::env::args().nth(1).as_deref() == Some("create-admin") {
        let arguments: Vec<String> = std::env::args().skip(2).collect();
        match create_admin::run(&arguments).await {
            Ok(created) => println!(
                "Administrator created.\n  Email     {}\n  Password  {}\nSign in with it: you will choose your own password, this one works for the first sign-in only.",
                created.email, created.password
            ),
            Err(message) => {
                eprintln!("{message}");
                std::process::exit(1);
            }
        }
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("migrate") {
        match migrate::run().await {
            Ok(version) => println!("Identity schema version {version} applied/verified"),
            Err(message) => {
                eprintln!("{message}");
                std::process::exit(1);
            }
        }
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("verify-journal") {
        let arguments: Vec<String> = std::env::args().skip(2).collect();
        match integrity::run(&arguments).await {
            Ok(summary) => println!("{summary}"),
            Err(message) => {
                eprintln!("{message}");
                std::process::exit(1);
            }
        }
        return;
    }
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_new(observability::log_filter(
                &std::env::var("RUST_LOG").unwrap_or_default(),
            ))
            .unwrap_or_else(|_| observability::log_filter("").into()),
        )
        .init();
    let mut config =
        Config::from_env().unwrap_or_else(|error| panic!("configuration error: {error}"));
    let demo_admin = DemoAdminConfig::from_env(config.installation_profile)
        .unwrap_or_else(|error| panic!("configuration error: {error}"));
    let mut demo_admin_password = config::demo_admin_password_from_env()
        .unwrap_or_else(|error| panic!("configuration error: {error}"));
    if demo_admin.is_some() != demo_admin_password.is_some() {
        panic!(
            "configuration error: SCALENGI_DEMO_ADMIN_EMAIL et un mot de passe de démonstration doivent être configurés ensemble"
        );
    }
    if config.installation_profile != config::InstallationProfile::Demo
        && demo_admin_password.is_some()
    {
        panic!(
            "configuration error: les identifiants SCALENGI_DEMO_ADMIN_* sont réservés au profil demo"
        );
    }
    let pool = db::connect(&config.database_url)
        .await
        .unwrap_or_else(|_| panic!("identity database initialization failed"));
    config.installation_profile = installation::initialize(
        &pool,
        &config,
        demo_admin.as_ref(),
        demo_admin_password.as_deref(),
    )
    .await
    // Say why (weak demo password, existing accounts…); the
    // messages never hold a secret.
    .unwrap_or_else(|cause| panic!("identity installation initialization failed: {cause}"));
    drop(demo_admin);
    if let Some(password) = demo_admin_password.as_mut() {
        password.zeroize();
    }
    drop(demo_admin_password);
    // One-machine installation (compose.yml): the first start creates the administrator
    // named by SCALENGI_INITIAL_ADMIN_EMAIL and prints its one-time password, once.
    if config.installation_profile == config::InstallationProfile::Standard
        && let Ok(email) = std::env::var("SCALENGI_INITIAL_ADMIN_EMAIL")
    {
        match create_admin::create(&pool, email.trim(), "Administrator", true).await {
            Ok(Some(created)) => println!(
                "\n  Scalengi administrator created.\n    Email     {}\n    Password  {}\n  This password works for the first sign-in only: you will choose your own.\n",
                created.email, created.password
            ),
            Ok(None) => {}
            Err(cause) => panic!("initial administrator: {cause}"),
        }
    }
    let oidc = oidc::initialize_service(
        &pool,
        config.oidc.clone(),
        config.oidc_client_secret.as_deref(),
    )
    .await
    .unwrap_or_else(|_| panic!("OIDC initialization failed"));
    let state = AppState {
        pool,
        config: Arc::new(config.clone()),
        oidc: Arc::new(RwLock::new(oidc)),
        registration: Default::default(),
    };
    second_factor::check_key(&state)
        .await
        .unwrap_or_else(|_| panic!("identity settings unavailable"));
    let pool = state.pool.clone();
    let app = app(state)
        .await
        .unwrap_or_else(|_| panic!("authentication layer initialization failed"));
    let listener = tokio::net::TcpListener::bind(config.bind)
        .await
        .unwrap_or_else(|_| panic!("auth server bind failed"));
    tracing::info!(address = %config.bind, "Scalengi identity server ready");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .unwrap_or_else(|_| panic!("auth server failed"));
    pool.close().await;
}

async fn app(state: AppState) -> Result<Router, String> {
    let origins = state
        .config
        .allowed_origins
        .iter()
        .filter_map(|origin| origin.parse::<HeaderValue>().ok())
        .collect::<Vec<_>>();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_credentials(true)
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE])
        .allow_headers([
            header::CONTENT_TYPE,
            header::HeaderName::from_static("x-csrf-token"),
        ]);
    let schema: String = crate::postgres::query_scalar("SELECT current_schema()")
        .fetch_one(&state.pool)
        .await
        .map_err(|_| "identity schema unavailable")?;
    let store = PostgresStore::new(state.pool.clone()).with_schema_name(schema)?;
    tokio::spawn(journal::watch_retention(state.pool.clone()));
    tokio::spawn(journal::watch_chain(state.pool.clone()));
    tokio::spawn(
        store
            .clone()
            .continuously_delete_expired(std::time::Duration::from_secs(10 * 60)),
    );
    let cookie_name = if state.config.cookie_secure {
        "__Host-scalengi_session"
    } else {
        "scalengi_session"
    };
    let session_layer = SessionManagerLayer::new(store)
        .with_name(cookie_name)
        .with_http_only(true)
        .with_same_site(SameSite::Lax)
        .with_secure(state.config.cookie_secure)
        .with_path("/")
        .with_expiry(Expiry::OnInactivity(Duration::seconds(
            state.config.session_lifetime_seconds,
        )));
    let dummy_password_hash = security::hash_password(security::random_token())
        .await
        .map_err(|error| format!("dummy password hash: {error}"))?;
    let backend = AuthBackend::new(
        state.pool.clone(),
        dummy_password_hash,
        state.config.encryption_key.clone(),
    );
    let auth_layer = AuthManagerLayerBuilder::new(backend, session_layer).build();
    let revision = crate::postgres::query_scalar::<_, String>(
        "SELECT value FROM settings WHERE key = 'oidc_configuration'",
    )
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| "identity settings unavailable")?;
    let refresh_state = oidc_refresh::RefreshState {
        app: state.clone(),
        revision: Arc::new(tokio::sync::Mutex::new(revision)),
    };
    Ok(Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/api/auth/bootstrap", get(auth::bootstrap))
        .route("/api/auth/administration", get(auth::administration_access))
        .route("/api/auth/register", post(auth::register))
        .route("/api/auth/login", post(auth::login))
        .route("/api/auth/me", get(auth::me).patch(auth::update_profile))
        .route("/api/auth/password", post(auth::change_password))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/auth/sessions", get(devices::list))
        .route("/api/auth/sessions/close-others", post(devices::close_others))
        .route("/api/auth/sessions/{handle}", delete(devices::close))
        .route("/api/auth/second-factor", get(second_factor::status))
        .route("/api/auth/second-factor/start", post(second_factor::start))
        .route("/api/auth/second-factor/confirm", post(second_factor::confirm))
        .route("/api/auth/second-factor/recovery-codes", post(second_factor::renew))
        .route("/api/auth/second-factor/disable", post(second_factor::disable))
        .route("/api/auth/oidc/config", get(oidc::configuration))
        .route("/api/auth/oidc/start", get(oidc::start))
        .route("/api/auth/oidc/link", post(oidc::link_account))
        .route("/api/auth/oidc/callback", get(oidc::callback))
        .route("/api/admin/users", get(admin::list_users).post(admin::create_user))
        .route("/api/admin/users/{id}", patch(admin::update_user).delete(admin::delete_user))
        .route("/api/admin/users/{id}/sessions/close", post(devices::close_account))
        .route("/api/admin/users/{id}/second-factor", get(second_factor::account_status))
        .route("/api/admin/users/{id}/second-factor/reset", post(second_factor::reset))
        .route("/api/admin/settings/second-factor", get(second_factor::setting).patch(second_factor::save_setting))
        .route("/api/admin/security-events", get(journal_api::list))
        .route("/api/admin/security-events/export", post(journal_api::export))
        .route("/api/admin/settings/security-retention", get(journal_api::retention).patch(journal_api::save_retention))
        .route("/api/admin/settings/registration", get(admin::registration_setting).patch(admin::update_registration_setting))
        .route("/api/admin/settings/oidc", get(oidc::admin_configuration).patch(oidc::update_admin_configuration))
        .fallback(|| async { (axum::http::StatusCode::NOT_FOUND, axum::Json(serde_json::json!({"error":{"code":"not_found","message":"Ressource introuvable."}}))) })
        .layer(SetResponseHeaderLayer::if_not_present(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")))
        .layer(SetResponseHeaderLayer::if_not_present(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer")))
        .layer(SetResponseHeaderLayer::if_not_present(header::CACHE_CONTROL, HeaderValue::from_static("no-store")))
        .layer(cors)
        .layer(axum::extract::DefaultBodyLimit::max(16 * 1024))
        // Inside the authentication layer, which provides the session.
        .layer(axum::middleware::from_fn_with_state(
            session_age::Limits {
                max_age: session_age::max_age_seconds()?,
                pool: state.pool.clone(),
            },
            session_age::enforce,
        ))
        .layer(auth_layer)
        .layer(axum::middleware::from_fn_with_state(refresh_state, oidc_refresh::refresh))
        .layer(axum::middleware::from_fn_with_state(state.config.cookie_secure, cookie_policy::normalize))
        .layer(axum::middleware::from_fn(observability::request))
        .with_state(state))
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .unwrap_or_else(|_| panic!("SIGTERM handler initialization failed"));
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = terminate.recv() => {} }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

fn healthcheck() -> bool {
    use std::io::{Read, Write};
    let Ok(bind) = std::env::var("SCALENGI_AUTH_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8788".into())
        .parse::<std::net::SocketAddr>()
    else {
        return false;
    };
    let address = std::net::SocketAddr::new(
        std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
        bind.port(),
    );
    let Ok(mut stream) =
        std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_secs(2))
    else {
        return false;
    };
    if stream
        .set_read_timeout(Some(std::time::Duration::from_secs(2)))
        .is_err()
        || stream
            .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .is_err()
    {
        return false;
    }
    let mut buffer = [0; 64];
    match stream.read(&mut buffer) {
        Ok(size) => buffer[..size].starts_with(b"HTTP/1.1 200"),
        Err(_) => false,
    }
}

#[cfg(test)]
#[path = "main_tests.rs"]
mod tests;
