//! Supported module surface; implementation and SQL remain private.
pub(crate) use super::numbering::catalog_numbers;
pub(crate) use super::repository::{Level, access, may_delete, process_record, version_count};
pub(crate) use super::repository::{
    category, category_grant, category_order, delete, detail, directory, favorite, grant, list,
    overview, page, placement, process, reorder, save, search,
};
#[cfg(test)]
pub(crate) use super::repository::{may_write_category, permission};
#[cfg(test)]
pub(crate) use super::repository::{placement_fits, sibling_order};

pub(crate) use super::inventory_scopes::{browsable_scopes, close_browsing, inventory_scope};
pub(crate) use super::link_targets::{
    link_scopes, resolve_link_targets, restore_category_available, search_link_targets,
};
pub(crate) use super::process_access::{
    archive_new, import_receipt, level as process_level, manage as manage_process, manages,
    process_access, process_context, process_directory, process_grant, process_permissions,
    record_import, require_archive, validate_creation,
};

#[cfg(feature = "feedback")]
pub(crate) use super::process_access::feedback_permissions;
