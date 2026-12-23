//! Supported module surface; implementation and SQL remain private.
pub(crate) use super::changes::changes;
pub(crate) use super::decorations::canvas_projection;
pub(crate) use super::inputs::{
    DiagramImportInput, DraftAction, DraftDecisionInput, DraftInput, HierarchyImportInput,
    ProcessImportInput, VersionCapture, VersionRestoreInput, Whole,
};
pub(crate) use super::repository::{create_empty, fingerprint, head_revision, import_new};
pub(crate) use super::repository::{
    journal, live_commits, neighborhood, persist, reader_snapshot, receipt, resume, search,
    snapshot,
};
pub(crate) use super::reviews::{
    catalog_config as catalog_validation, config as validation_config, enabled as circuit_enabled,
    reads_history, save_catalog_config as save_catalog_validation,
};
pub(crate) use super::shares::{
    create as create_public_share, list as public_shares, public_read,
    revoke as revoke_public_share,
};
pub(crate) use super::versions::{drop_draft, follow_draft, remove_version};

pub(crate) use super::links::version_element_links;
pub(crate) use super::links::{
    changed_links, element_links, link_revision, link_snapshot, link_sources, object_occurrences,
    restorable_links, restore_links, save_element_links, unreachable_new_links, visible_links,
};
// Occurrence facades consumed by optional modules only (ADR 0030).
#[cfg(feature = "feedback")]
pub(crate) use super::reading::{Shown, shown};
pub(crate) use super::reading::{describe as describe_reading, reads_copy};
pub use super::repository::{element_context, existing_node_ids};
pub(crate) use super::responsibilities::{
    responsibilities, responsibility_matrix, responsibility_revision, responsibility_snapshot,
    responsibility_subjects, save_responsibilities,
};
pub(crate) use super::responsibilities::{
    restoration_subjects_available, restore_responsibilities,
};
pub(crate) use super::restores::restoration_receipt;
pub(crate) use super::restores::{restore_preview, restore_version};
pub(crate) use super::versions::{
    capture_backup, demo_submit, draft, draft_action, history, version,
};

#[cfg(feature = "feedback")]
pub(crate) use super::repository::feedback_target;
