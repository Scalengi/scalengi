//! Authenticated identity projection and per-editor scope; provider roles never grant platform rights.
use serde::{Deserialize, Serialize};
use uuid::Uuid;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub is_active: bool,
    /// A password set by an administrator is changed before
    /// anything else; the core API refuses every other request until then.
    #[serde(default)]
    pub must_change_password: bool,
    /// How the account signs in: only single sign-on accounts join the designated
    /// organization by themselves.
    #[serde(default = "local_provider")]
    pub auth_provider: String,
}
fn local_provider() -> String {
    "local".into()
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub user: User,
    pub csrf_token: String,
    pub installation_profile: String,
    #[serde(skip)]
    pub cookies: Vec<String>,
}

#[derive(Clone, Copy)]
pub(crate) struct EditorContext {
    pub organization: Uuid,
    pub document: Uuid,
    pub editor: Uuid,
}

/// Where a request came from, kept on each audit event its transaction writes.
#[derive(Clone, Default)]
pub struct Origin {
    pub request_id: String,
    pub client_address: String,
    pub user_agent: String,
    pub method: String,
    pub route: String,
    /// The page shows the published version (reading mode, ADR 0043): writers then read
    /// the frozen copy too. It only ever narrows what a request reads.
    pub published_reading: bool,
}

/// The client behind the request being served, told to the identity service so that its
/// security journal names where a sign-in came from.
#[derive(Clone, Default)]
pub struct Client {
    pub request_id: String,
    pub address: String,
    pub user_agent: String,
}
tokio::task_local! {
    /// Set by the HTTP transport for each request; absent in background work.
    pub static CLIENT: Client;
}
