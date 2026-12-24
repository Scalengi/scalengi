pub mod modeling;
pub mod notation_rules;
pub mod releases;
pub mod semantics;
pub mod translations;

/// Domain failures have no HTTP/framework dependency; mapping is owned by the adapter.
#[derive(Debug)]
pub enum Failure {
    Invalid,
    Conflict,
    Incompatible,
}
pub type Result<T> = std::result::Result<T, Failure>;
impl Failure {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Invalid => "INVALID_MODELING_TRANSACTION",
            Self::Conflict => "MODELING_CONFLICT",
            Self::Incompatible => "MODELING_VERSION_INCOMPATIBLE",
        }
    }
}
impl From<serde_json::Error> for Failure {
    fn from(_: serde_json::Error) -> Self {
        Self::Invalid
    }
}
pub trait ShapeRegistry {
    fn shape(&self, id: &str) -> Option<&serde_json::Value>;
}
