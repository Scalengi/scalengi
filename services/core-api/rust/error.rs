//! Transport-independent failure categories; no SQL details or sensitive payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Invalid,
    Unauthorized,
    Forbidden,
    NotFound,
    Conflict,
    Expired,
    TooLarge,
    UnsupportedMedia,
    Limited,
    Internal,
    Unavailable,
    /// Preserve an upstream client rejection without propagating its response body.
    ExternalRejection(u16),
}
impl Kind {
    fn from_status(status: u16) -> Self {
        match status {
            400 => Self::Invalid,
            401 => Self::Unauthorized,
            403 => Self::Forbidden,
            404 => Self::NotFound,
            409 => Self::Conflict,
            410 => Self::Expired,
            413 => Self::TooLarge,
            415 => Self::UnsupportedMedia,
            429 => Self::Limited,
            500 => Self::Internal,
            503 => Self::Unavailable,
            _ if (400..=499).contains(&status) => Self::ExternalRejection(status),
            _ => Self::Internal,
        }
    }
}
#[derive(Debug)]
pub struct Error {
    pub kind: Kind,
    pub code: &'static str,
}
pub type Result<T> = std::result::Result<T, Error>;
impl Error {
    pub fn new(status: u16, code: &'static str) -> Self {
        Self {
            kind: Kind::from_status(status),
            code,
        }
    }
    pub fn invalid() -> Self {
        Self::new(400, "INVALID_REQUEST")
    }
    pub fn internal() -> Self {
        Self::new(500, "INTERNAL_ERROR")
    }
    pub fn found<T>(v: Option<T>) -> Result<T> {
        v.ok_or(Self::new(404, "NOT_FOUND"))
    }
}
impl From<sqlx_core::error::Error> for Error {
    fn from(e: sqlx_core::error::Error) -> Self {
        if let sqlx_core::error::Error::Database(ref d) = e {
            match d.code().as_deref() {
                // The transaction of a preview is read-only (ADR 0054), whatever the operation.
                Some("25006") => return Self::new(403, "VIEW_AS_READ_ONLY"),
                Some("23505") => return Self::new(409, "ALREADY_EXISTS"),
                Some("23503") => return Self::new(409, "RESOURCE_IN_USE"),
                // Cancelled in favour of a concurrent change: nothing was kept, and the same
                // request may succeed at once.
                Some("40001" | "40P01") => return Self::new(503, "BUSY"),
                // A value the schema let through and the database refuses
                // (table check, text PostgreSQL cannot store, number or text out of range)
                // is the caller's mistake, not a failure of the service.
                Some("23514" | "22021" | "22P05" | "22001" | "22003") => return Self::invalid(),
                _ => {}
            }
        }
        // Neither SQL parameters nor driver messages belong in logs/responses; the class
        // of the error is neither, and tells a timeout from a broken statement.
        let sqlstate = match &e {
            sqlx_core::error::Error::Database(d) => d.code().map(|code| code.into_owned()),
            _ => None,
        };
        tracing::error!(
            sqlstate = sqlstate.as_deref().unwrap_or("none"),
            "Database operation failed"
        );
        Self::internal()
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::invalid()
    }
}

impl From<crate::domain::Failure> for Error {
    fn from(e: crate::domain::Failure) -> Self {
        let status = match e {
            crate::domain::Failure::Invalid => 400,
            crate::domain::Failure::Conflict | crate::domain::Failure::Incompatible => 409,
        };
        Self::new(status, e.code())
    }
}
