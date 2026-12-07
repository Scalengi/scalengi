//! Reload persisted OIDC settings across instances. Storage/discovery failures fail closed.
use crate::state::AppState;
use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Clone)]
pub struct RefreshState {
    pub app: AppState,
    pub revision: Arc<Mutex<Option<String>>>,
}

pub async fn refresh(State(state): State<RefreshState>, request: Request, next: Next) -> Response {
    let outcome = async {
        let mut revision = state.revision.lock().await;
        let stored = crate::postgres::query_scalar::<_, String>(
            "SELECT value FROM settings WHERE key = 'oidc_configuration'",
        )
        .fetch_optional(&state.app.pool)
        .await
        .map_err(|_| ())?;
        if *revision != stored {
            let service = crate::oidc::initialize_service(
                &state.app.pool,
                state.app.config.oidc.clone(),
                state.app.config.oidc_client_secret.as_deref(),
            )
            .await
            .map_err(|_| ())?;
            *state.app.oidc.write().await = service;
            *revision = stored;
        }
        Ok::<_, ()>(())
    }
    .await;
    match outcome {
        Ok(()) => next.run(request).await,
        Err(()) => (StatusCode::SERVICE_UNAVAILABLE, axum::Json(serde_json::json!({"error":{"code":"identity_unavailable","message":"Identité indisponible."}}))).into_response(),
    }
}
