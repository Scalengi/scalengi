//! The only Core surface an extension may use. Everything else stays private.
pub use crate::application::request::Target;
pub use crate::error::{Error, Result};
pub use crate::extension::{Budget, Call, Extension, Hooks, Overlay, StartContext};
pub use crate::infrastructure::database as db;
pub use crate::infrastructure::digest::sha256;
pub use crate::modules::organization::public::modules as organization_modules;
pub use crate::protocol::{Protocol, string};

pub mod auth {
    pub use crate::modules::authorization::public::{Actor, Role, audit, uuid};
}

pub mod documents {
    pub use crate::modules::documents::public::{element_context, existing_node_ids};
}

pub mod inventory {
    pub use crate::modules::inventory::public::{definition, object};
}
