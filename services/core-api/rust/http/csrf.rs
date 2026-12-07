use crate::{
    context::Session,
    error::{Error, Result},
};
use axum::http::HeaderMap;
use subtle::ConstantTimeEq;
pub fn mutation(session: &Session, headers: &HeaderMap, origin: &str) -> Result<()> {
    let supplied = headers
        .get("x-csrf-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(origin)
        || supplied.len() != session.csrf_token.len()
        || !bool::from(supplied.as_bytes().ct_eq(session.csrf_token.as_bytes()))
    {
        return Err(Error::new(403, "CSRF_REJECTED"));
    }
    Ok(())
}
