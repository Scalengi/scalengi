//! HTTP and SSE failure mapping is owned by the transport.
use crate::error::{Error, Kind};
use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
#[derive(Clone)]
pub(super) struct ErrorCode(pub &'static str);
pub(super) fn status(kind: Kind) -> StatusCode {
    match kind {
        Kind::Invalid => StatusCode::BAD_REQUEST,
        Kind::Unauthorized => StatusCode::UNAUTHORIZED,
        Kind::Forbidden => StatusCode::FORBIDDEN,
        Kind::NotFound => StatusCode::NOT_FOUND,
        Kind::Conflict => StatusCode::CONFLICT,
        Kind::Expired => StatusCode::GONE,
        Kind::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        Kind::UnsupportedMedia => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        Kind::Limited => StatusCode::TOO_MANY_REQUESTS,
        Kind::Internal => StatusCode::INTERNAL_SERVER_ERROR,
        Kind::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        Kind::ExternalRejection(value) => {
            StatusCode::from_u16(value).unwrap_or(StatusCode::BAD_REQUEST)
        }
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let mut response = (status(self.kind), Json(json!({"error":self.code}))).into_response();
        response.extensions_mut().insert(ErrorCode(self.code));
        response
    }
}
