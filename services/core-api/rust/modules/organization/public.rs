//! Supported module surface; implementation and SQL remain private.
pub(crate) use super::branding::{
    DEFAULT_TOOL_NAME, Image as BrandingImage, branding, public_branding,
    public_image as public_branding_image, save_branding,
};
pub(crate) use super::inputs::{AuthProvider, InstanceAdmin, MemberAuthentication, MemberInput};
pub use super::repository::modules;
#[cfg(test)]
pub(crate) use super::repository::subject_types_of;
pub(crate) use super::repository::{
    access_roles, add_member, catalog_roles, change_member, create, delete_access_role,
    delete_role, directory, instance_admin_candidate_ids, instance_admins, labels,
    member_account_ids, member_authentications, member_ceilings, member_page, members,
    modeling_guidance, organizations, preferences, rename, responsibility_mode,
    responsibility_subject_types, role_aliases, role_page, roles, roles_with_aliases,
    save_access_role, save_content_languages, save_language_settings, save_modeling_guidance,
    save_responsibility_mode, save_role, save_sso_provisioning, set_instance_admin,
    set_member_active, set_member_authentication, set_module, sso_provisioning, workspace,
};
