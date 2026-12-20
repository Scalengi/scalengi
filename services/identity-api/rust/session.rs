//! The signed-in session of a request: who is signed in, and the session that carries it.
use std::ops::Deref;

use axum::{
    extract::FromRequestParts,
    http::{Extensions, request::Parts},
};
use tower_sessions::Session;

use crate::{backend::AuthBackend, error::ApiError};

/// axum-login keeps its session private. The middleware puts the same session in the
/// request, so both are read together and always describe the same browser.
#[derive(Clone)]
pub struct AuthSession {
    auth: axum_login::AuthSession<AuthBackend>,
    pub session: Session,
}

impl AuthSession {
    pub fn of(extensions: &Extensions) -> Option<Self> {
        Some(Self {
            auth: extensions.get().cloned()?,
            session: extensions.get().cloned()?,
        })
    }
}

impl Deref for AuthSession {
    type Target = axum_login::AuthSession<AuthBackend>;

    fn deref(&self) -> &Self::Target {
        &self.auth
    }
}

impl<S: Send + Sync> FromRequestParts<S> for AuthSession {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        Self::of(&parts.extensions)
            .ok_or_else(|| ApiError::Internal("session middleware missing".into()))
    }
}
