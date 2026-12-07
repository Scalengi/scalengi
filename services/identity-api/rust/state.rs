use std::sync::Arc;

use crate::postgres::PgPool;
use tokio::sync::{RwLock, Semaphore, SemaphorePermit};

use crate::{config::Config, error::ApiError, oidc::OidcService};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub oidc: Arc<RwLock<Option<Arc<OidcService>>>>,
    pub registration: RegistrationSlot,
}

/// One registration may compute a password hash at a time on this instance, so that
/// open registration can never occupy the password workers needed by logins.
#[derive(Clone)]
pub struct RegistrationSlot(Arc<Semaphore>);

impl Default for RegistrationSlot {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(1)))
    }
}

impl RegistrationSlot {
    pub fn try_acquire(&self) -> Result<SemaphorePermit<'_>, ApiError> {
        self.0.try_acquire().map_err(|_| ApiError::rate_limited())
    }
}

impl AppState {
    pub async fn oidc_service(&self) -> Option<Arc<OidcService>> {
        self.oidc.read().await.clone()
    }
}
