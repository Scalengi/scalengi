//! Authenticated identity projection and per-editor scope; provider roles never grant platform rights.
use crate::error::{Error, Result};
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
    /// The instance requires a second factor this account does not have yet (ADR 0063):
    /// refused in the same way until it is set up.
    #[serde(default)]
    pub must_enrol_second_factor: bool,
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
impl Session {
    /// Refuses a session that must first change its password or set up its second factor.
    pub fn ready(&self) -> Result<()> {
        if self.user.must_change_password {
            return Err(Error::new(403, "PASSWORD_CHANGE_REQUIRED"));
        }
        if self.user.must_enrol_second_factor {
            return Err(Error::new(403, "SECOND_FACTOR_ENROLMENT_REQUIRED"));
        }
        Ok(())
    }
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
    /// The language the page shows texts in (ADR 0057); only one the organization offers
    /// counts. Absent for a script: it reads the reference.
    pub content_locale: Option<String>,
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

/// What an administrator looks through (ADR 0054). `None` keeps their own value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewAs {
    pub access_role: Option<Uuid>,
    pub function: Option<ViewedFunction>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewedFunction {
    /// Someone who holds no function at all.
    Nobody,
    One(Uuid),
}
impl ViewAs {
    /// From the two choices as sent: an identifier, `none` for no function, or nothing to
    /// keep one's own. Keeping both is no preview at all.
    pub fn parse(role: Option<&str>, function: Option<&str>) -> Result<Self> {
        let refused = || Error::new(400, "VIEW_AS_INVALID");
        let id = |value: &str| Uuid::parse_str(value).map_err(|_| refused());
        if role.is_none() && function.is_none() {
            return Err(refused());
        }
        Ok(Self {
            access_role: role.map(id).transpose()?,
            function: match function {
                None => None,
                Some("none") => Some(ViewedFunction::Nobody),
                Some(function) => Some(ViewedFunction::One(id(function)?)),
            },
        })
    }
}
tokio::task_local! {
    /// Set by the HTTP transport for a request sent while viewing as someone else.
    pub static VIEW_AS: ViewAs;
}
pub fn viewing_as() -> Option<ViewAs> {
    VIEW_AS.try_with(|choice| *choice).ok()
}
