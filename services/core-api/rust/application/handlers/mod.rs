mod catalog;
mod documents;
#[cfg(feature = "feedback")]
mod feedback;
mod inventory;
mod notifications;
use crate::{
    application::request::{Command, Operation},
    context::Session,
    error::{Error, Result},
    infrastructure::{collaboration::Temporary, database as db},
    modules::{
        authorization::public as auth, inventory::public as records, odata::public as odata,
    },
    protocol::Protocol,
};
use serde_json::Value;
/// Role ceiling of an operation (ADR 0032), checked before any domain rule. Resource rights
/// (catalog and process grants, ownership) still apply inside each module.
pub(super) fn ceiling(operation: &Operation) -> Option<&'static str> {
    Some(match operation {
        Operation::Feedbacks | Operation::FeedbackDetail | Operation::FeedbackSummary => {
            "process.read"
        }
        Operation::CreateFeedback | Operation::ReplyFeedback | Operation::VoteFeedback => {
            "process.comment"
        }
        // Verbatim analyses only read feedbacks the actor may read.
        Operation::FeedbackReportPreview
        | Operation::FeedbackReports
        | Operation::FeedbackReport => "process.read",
        Operation::SaveFeedbackReport | Operation::DeleteFeedbackReport => "process.comment",
        Operation::SearchProcesses => "process.read",
        // Feed tokens only ever read what the member reads. Listing, revoking and
        // deleting one's own tokens stays open after losing process.read.
        Operation::CreateOdataToken => "process.read",
        // The people who manage members revoke a leaked token.
        Operation::OrganizationOdataTokens | Operation::RevokeMemberOdataToken => "members.manage",
        // A designated validator decides whatever their access role: the draft actions
        // check the right to edit for every other action themselves; restoring an
        // earlier version is the one action with its own right.
        Operation::RestoreProcessVersion => "process.versions",
        // Removing a version is for administrators; the module checks the role.
        Operation::RemoveProcessVersion => "process.read",
        Operation::CreatePublicShare | Operation::RevokePublicShare => "process.share",
        Operation::CreateCatalog => "catalog.create",
        // The organization settings refuse before reading the body.
        Operation::SaveBranding
        | Operation::SaveLanguageSettings
        | Operation::SaveContentLanguages
        | Operation::SaveModelingGuidance
        | Operation::SaveResponsibilityMode
        | Operation::RenameOrganization => "org.settings",
        // Importing a diagram or a hierarchy is its own right; the catalog
        // level (create) still applies on top, in each creation.
        Operation::ImportProcess | Operation::ImportHierarchy | Operation::ImportDiagram => {
            "catalog.import"
        }
        Operation::UpdateStatus => crate::application::releases::UPDATES_PERMISSION,
        // An object reached from a diagram link needs inventory.read only, with
        // the inventory types (definitions, layers) that describe its fields. The
        // Inventories area (object lists, views, access, source, export) needs
        // inventory.browse.
        Operation::Inventories
        | Operation::InventoryLayers
        | Operation::InventoryObject
        | Operation::InventoryObjectOccurrences
        | Operation::InventoryRelations
        | Operation::InventoryTypeRelations
        | Operation::InventoryObjectLinks
        | Operation::CatalogInventoryScopes
        | Operation::CatalogInventoryObjects => "inventory.read",
        Operation::InventoryAccess
        | Operation::InventoryObjects
        | Operation::QueryInventoryObjects
        | Operation::InventoryListViews
        | Operation::InventorySource
        | Operation::SaveInventoryListView
        | Operation::DeleteInventoryListView
        | Operation::ExportInventory => "inventory.browse",
        // Writing objects follows the inventory (inventory.edit when
        // open, its editing grant when restricted), checked in the module. A link follows
        // the source inventory of its relation, from either side.
        Operation::SaveInventoryObject
        | Operation::DeleteInventoryObject
        | Operation::ChangeInventoryObjectLinks
        | Operation::BulkInventoryObjects => "inventory.read",
        // The metamodel (types, relations, layers, initial model, repository
        // import) has its own permission; inventory.configure keeps access and shared views.
        Operation::MetamodelPreset
        | Operation::InstallMetamodel
        | Operation::OrderInventoryLayers
        | Operation::SaveInventoryLayer
        | Operation::DeleteInventoryLayer
        | Operation::AssignInventoryLayer
        | Operation::SaveInventory
        | Operation::CheckInventoryConversion
        | Operation::SaveInventoryRelation
        | Operation::CheckInventoryRelation
        | Operation::DeleteInventoryRelation
        | Operation::DeleteInventory
        | Operation::ImportInventory => "metamodel.manage",
        Operation::SaveInventoryAccess
        | Operation::GrantInventoryPermission
        | Operation::DeleteInventoryPermission => "inventory.configure",
        // An inventory fed by an OData service is configured with odata.manage.
        Operation::SaveInventorySource
        | Operation::SyncInventorySource
        | Operation::DeleteInventorySource
        | Operation::DiscoverInventorySource
        | Operation::PreviewInventorySource => "odata.manage",
        Operation::AuditEvents | Operation::ExportAuditEvents | Operation::AuditRetention => {
            "audit.read"
        }
        // Administration refuses before reading the body: no validation detail for
        // someone who may not make the change at all.
        Operation::AddMember
        | Operation::ChangeMember
        | Operation::SetMemberActive
        | Operation::DeleteMember => "members.manage",
        Operation::CreateAccessRole | Operation::UpdateAccessRole | Operation::DeleteAccessRole => {
            "roles.manage"
        }
        Operation::CreateRole | Operation::UpdateRole | Operation::DeleteRole => "functions.manage",
        _ => return None,
    })
}
/// Refusals worth a trace, written apart from the refused change:
/// attempts to give or take rights one does not hold, and any refusal on administration.
/// Ordinary read refusals stay out of the journal.
pub(super) fn sensitive_refusal(operation: &Operation, error: &Error) -> bool {
    const ESCALATION: &[&str] = &[
        "ROLE_NOT_ASSIGNABLE",
        "ROLE_RIGHTS_NOT_HELD",
        "SYSTEM_ROLE_ADMIN_ONLY",
        "MEMBER_NOT_MANAGEABLE",
        "FUNCTION_RIGHTS_NOT_HELD",
        "SELF_ROLE_CHANGE",
        "SELF_INSTANCE_ADMIN",
        "INSTANCE_ADMIN_REQUIRED",
        "ADMIN_ROLE_REQUIRED",
        "ADMIN_GOVERNANCE_REQUIRED",
        "SELF_AUTHENTICATION",
    ];
    let administration = matches!(
        operation,
        Operation::CreateAccessRole
            | Operation::UpdateAccessRole
            | Operation::DeleteAccessRole
            | Operation::AddMember
            | Operation::ChangeMember
            | Operation::DeleteMember
            | Operation::SetMemberActive
            | Operation::SetMemberAuthentication
            | Operation::SetInstanceAdmin
            | Operation::SaveSsoProvisioning
            | Operation::CreateRole
            | Operation::UpdateRole
            | Operation::DeleteRole
            | Operation::SaveBranding
            | Operation::SaveLanguageSettings
            | Operation::SaveContentLanguages
            | Operation::SetOrganizationModule
            | Operation::SaveModelingGuidance
            | Operation::SaveResponsibilityMode
            | Operation::SaveAuditRetention
            | Operation::RenameOrganization
            | Operation::RevokeMemberOdataToken
    );
    ESCALATION.contains(&error.code)
        || (administration && error.kind == crate::error::Kind::Forbidden)
}
/// Operations whose target is one existing inventory.
fn targets_inventory(operation: &Operation) -> bool {
    matches!(
        operation,
        Operation::InventoryObject
            | Operation::InventoryObjectOccurrences
            | Operation::InventoryTypeRelations
            | Operation::InventoryObjectLinks
            | Operation::ChangeInventoryObjectLinks
            | Operation::InventoryAccess
            | Operation::InventoryObjects
            | Operation::QueryInventoryObjects
            | Operation::InventoryListViews
            | Operation::InventorySource
            | Operation::SaveInventoryListView
            | Operation::DeleteInventoryListView
            | Operation::SaveInventoryObject
            | Operation::DeleteInventoryObject
            | Operation::BulkInventoryObjects
            | Operation::SyncInventorySource
            | Operation::SaveInventorySource
            | Operation::DeleteInventorySource
            | Operation::DiscoverInventorySource
            | Operation::PreviewInventorySource
            | Operation::SaveInventoryAccess
            | Operation::GrantInventoryPermission
            | Operation::DeleteInventoryPermission
            | Operation::CheckInventoryConversion
            | Operation::DeleteInventory
    )
}
/// Operations that open an existing inventory itself, as opposed to one object reached
/// from a link. Those who configure inventories or feeds keep reaching their settings.
fn opens_inventory(operation: &Operation, a: &auth::Actor) -> bool {
    match operation {
        Operation::InventoryObjects
        | Operation::QueryInventoryObjects
        | Operation::InventoryListViews
        | Operation::SaveInventoryListView
        | Operation::DeleteInventoryListView
        | Operation::BulkInventoryObjects
        | Operation::SaveInventoryObject
        | Operation::DeleteInventoryObject => true,
        Operation::InventoryAccess => !a.can("inventory.configure"),
        Operation::InventorySource => !a.can("inventory.configure") && !a.can("odata.manage"),
        _ => false,
    }
}
/// The role ceiling of an operation, checked before any domain rule. An inventory the
/// actor cannot see answers 404 whatever their role, as when they could.
pub(super) async fn admit(
    tx: &mut db::Tx,
    a: &auth::Actor,
    operation: &Operation,
    target: Option<uuid::Uuid>,
) -> Result<()> {
    let Some(permission) = ceiling(operation) else {
        return Ok(());
    };
    let mut allowed = a.require(permission);
    // The Inventories area shows objects, so it also needs reading them.
    if allowed.is_ok() && permission == "inventory.browse" {
        allowed = a.require("inventory.read");
    }
    if let Err(error) = allowed {
        // Without inventory.read every inventory is out of reach: the role answers.
        if a.can("inventory.read")
            && targets_inventory(operation)
            && let Some(key) = target
            && records::definition(tx, a, key).await.is_err()
        {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        return Err(error);
    }
    // "Links only": the list and what goes with it answer as if they did not exist.
    if opens_inventory(operation, a)
        && let Some(key) = target
        && !records::browsable(&records::definition(tx, a, key).await?)
    {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    Ok(())
}
pub(super) async fn dispatch(
    p: &Protocol,
    temporary: &Temporary,
    releases: &crate::application::releases::Releases,
    tx: &mut db::Tx,
    a: &auth::Actor,
    session: &Session,
    command: Command,
) -> Result<Value> {
    admit(tx, a, &command.operation, command.target.id().ok()).await?;
    match command.operation {
        #[cfg(feature = "feedback")]
        Operation::Feedbacks
        | Operation::CreateFeedback
        | Operation::FeedbackDetail
        | Operation::FeedbackSummary
        | Operation::ReplyFeedback
        | Operation::VoteFeedback
        | Operation::TreatFeedback
        | Operation::DeleteFeedbackMessage
        | Operation::FeedbackReportPreview
        | Operation::FeedbackReports
        | Operation::FeedbackReport
        | Operation::SaveFeedbackReport
        | Operation::DeleteFeedbackReport => feedback::execute(p, tx, a, command, session).await,
        Operation::Extension(route) => {
            let Command {
                target,
                input,
                query,
                ..
            } = command;
            p.extension(route)?
                .execute(crate::extension::Call {
                    protocol: p,
                    tx,
                    actor: a,
                    operation: &route.operation,
                    target,
                    input,
                    query,
                })
                .await
        }
        Operation::MetamodelPreset
        | Operation::InstallMetamodel
        | Operation::InventoryLayers
        | Operation::OrderInventoryLayers
        | Operation::SaveInventoryLayer
        | Operation::DeleteInventoryLayer
        | Operation::AssignInventoryLayer
        | Operation::Inventories
        | Operation::SaveInventory
        | Operation::CheckInventoryConversion
        | Operation::InventoryRelations
        | Operation::SaveInventoryRelation
        | Operation::CheckInventoryRelation
        | Operation::DeleteInventoryRelation
        | Operation::InventoryTypeRelations
        | Operation::InventoryObjectLinks
        | Operation::ChangeInventoryObjectLinks
        | Operation::DeleteInventory
        | Operation::InventoryObjects
        | Operation::InventoryObject
        | Operation::InventoryObjectOccurrences
        | Operation::SaveInventoryObject
        | Operation::DeleteInventoryObject
        | Operation::QueryInventoryObjects
        | Operation::BulkInventoryObjects
        | Operation::InventoryListViews
        | Operation::SaveInventoryListView
        | Operation::DeleteInventoryListView
        | Operation::ExportInventory
        | Operation::ImportInventory
        | Operation::InventoryAccess
        | Operation::SaveInventoryAccess
        | Operation::GrantInventoryPermission
        | Operation::DeleteInventoryPermission => inventory::execute(p, tx, a, command).await,
        Operation::Notifications
        | Operation::MarkNotificationRead
        | Operation::MarkNotificationsRead
        | Operation::UpdateStatus => notifications::execute(releases, tx, a, command).await,
        Operation::ModelingGuidance
        | Operation::SaveModelingGuidance
        | Operation::ResponsibilityMode
        | Operation::SaveResponsibilityMode
        | Operation::Branding
        | Operation::SaveBranding
        | Operation::SaveLanguageSettings
        | Operation::SaveContentLanguages
        | Operation::AccessRoles
        | Operation::CreateAccessRole
        | Operation::UpdateAccessRole
        | Operation::DeleteAccessRole
        | Operation::SetOrganizationModule
        | Operation::RenameOrganization
        | Operation::Members
        | Operation::AddMember
        | Operation::ChangeMember
        | Operation::SetMemberActive
        | Operation::MemberAuthentications
        | Operation::SetMemberAuthentication
        | Operation::InstanceAdmins
        | Operation::SetInstanceAdmin
        | Operation::SsoProvisioning
        | Operation::SaveSsoProvisioning
        | Operation::DeleteMember
        | Operation::Roles
        | Operation::CreateRole
        | Operation::UpdateRole
        | Operation::DeleteRole
        | Operation::Overview
        | Operation::SearchProcesses
        | Operation::SearchCatalogs
        | Operation::SearchMembers
        | Operation::SearchRoles
        | Operation::Catalogs
        | Operation::CreateCatalog
        | Operation::CatalogDetail
        | Operation::CatalogInventoryScopes
        | Operation::CatalogInventoryObjects
        | Operation::UpdateCatalog
        | Operation::DeleteCatalog
        | Operation::CatalogSubjects
        | Operation::CreateCategory
        | Operation::UpdateCategory
        | Operation::DeleteCategory
        | Operation::OrderCategories
        | Operation::PlaceProcess
        | Operation::MoveProcess
        | Operation::GrantPermission
        | Operation::DeletePermission
        | Operation::GrantCategoryPermission
        | Operation::DeleteCategoryPermission
        | Operation::CreateProcess
        | Operation::UpdateProcess
        | Operation::DeleteProcess
        | Operation::Favorite => catalog::execute(p, tx, a, command).await,
        Operation::Responsibilities
        | Operation::ResponsibilityMatrix
        | Operation::CanvasProjection
        | Operation::ValidationConfig
        | Operation::CatalogValidation
        | Operation::SaveCatalogValidation
        | Operation::PublicShares
        | Operation::CreatePublicShare
        | Operation::RevokePublicShare
        | Operation::SaveResponsibilities
        | Operation::ResponsibilitySubjects
        | Operation::VersionElementLinks
        | Operation::ElementLinks
        | Operation::SaveElementLinks
        | Operation::LinkTargets
        | Operation::LinkScopes
        | Operation::LinkSources
        | Operation::RestoreProcessVersionPreview
        | Operation::RestoreProcessVersion
        | Operation::RemoveProcessVersion
        | Operation::ProcessDraft
        | Operation::ProcessHistory
        | Operation::ProcessChanges
        | Operation::ProcessVersion
        | Operation::SubmitProcessDraft
        | Operation::PublishProcessDraft
        | Operation::WithdrawProcessDraft
        | Operation::DecideProcessDraft
        | Operation::ProcessContext
        | Operation::ProcessSubjects
        | Operation::ProcessPermissions
        | Operation::GrantProcessPermission
        | Operation::DeleteProcessPermission
        | Operation::ImportProcess
        | Operation::ImportHierarchy
        | Operation::CreateDiagram
        | Operation::ImportDiagram
        | Operation::Snapshot
        | Operation::Commit
        | Operation::Journal
        | Operation::Resume
        | Operation::SearchElements
        | Operation::Neighborhood
        | Operation::Join
        | Operation::UpdatePresence
        | Operation::Leave => documents::execute(p, tx, a, command, temporary, session).await,
        // System administrators only, checked in the module.
        Operation::RecordViewAs => {
            let input = p.input("viewAsInput", command.input)?;
            auth::record_view_as(tx, a, &input).await
        }
        // audit.read; changing the retention stays with system administrators.
        Operation::AuditEvents => auth::audit_page(tx, a, &command.query).await,
        Operation::ExportAuditEvents => {
            let input = p.input("auditExportInput", command.input)?;
            auth::export_audit(tx, a, &input).await
        }
        Operation::AuditRetention => auth::audit_retention(tx, a).await,
        Operation::SaveAuditRetention => {
            let input = p.input("auditRetention", command.input)?;
            auth::save_audit_retention(tx, a, &input).await
        }
        Operation::OdataTokens => odata::tokens(tx, a).await,
        Operation::CreateOdataToken => {
            let input = p.input("odataTokenInput", command.input)?;
            odata::create(tx, a, &input).await
        }
        Operation::RevokeOdataToken => odata::revoke(tx, a, command.target.id()?).await,
        Operation::DeleteOdataToken => odata::delete(tx, a, command.target.id()?).await,
        Operation::OrganizationOdataTokens => odata::organization_tokens(tx, a).await,
        Operation::RevokeMemberOdataToken => {
            odata::revoke_member_token(tx, a, command.target.id()?).await
        }
        _ => Err(Error::new(404, "NOT_FOUND")),
    }
}
#[cfg(test)]
mod tests {
    use super::ceiling;
    use crate::application::request::Operation;

    #[test]
    fn administration_ceilings_are_split() {
        // ADR 0039: the metamodel, OData sources and the audit trail each have
        // their own permission; inventory.configure keeps access to restricted inventories.
        for operation in [
            Operation::MetamodelPreset,
            Operation::InstallMetamodel,
            Operation::OrderInventoryLayers,
            Operation::SaveInventoryLayer,
            Operation::DeleteInventoryLayer,
            Operation::AssignInventoryLayer,
            Operation::SaveInventory,
            Operation::SaveInventoryRelation,
            Operation::CheckInventoryRelation,
            Operation::DeleteInventoryRelation,
            Operation::DeleteInventory,
            Operation::ImportInventory,
        ] {
            assert_eq!(ceiling(&operation), Some("metamodel.manage"));
        }
        for operation in [
            Operation::SaveInventorySource,
            Operation::SyncInventorySource,
            Operation::DeleteInventorySource,
            Operation::DiscoverInventorySource,
            Operation::PreviewInventorySource,
        ] {
            assert_eq!(ceiling(&operation), Some("odata.manage"));
        }
        for operation in [
            Operation::SaveInventoryAccess,
            Operation::GrantInventoryPermission,
            Operation::DeleteInventoryPermission,
        ] {
            assert_eq!(ceiling(&operation), Some("inventory.configure"));
        }
        for operation in [
            Operation::AuditEvents,
            Operation::ExportAuditEvents,
            Operation::AuditRetention,
        ] {
            assert_eq!(ceiling(&operation), Some("audit.read"));
        }
        // Erasing old events is checked in the repository: system administrators only.
        assert_eq!(ceiling(&Operation::SaveAuditRetention), None);
        // Personal feed tokens keep their own rule: reading processes.
        assert_eq!(ceiling(&Operation::CreateOdataToken), Some("process.read"));
        assert_eq!(ceiling(&Operation::AddMember), Some("members.manage"));
        assert_eq!(ceiling(&Operation::UpdateAccessRole), Some("roles.manage"));
        assert_eq!(ceiling(&Operation::CreateRole), Some("functions.manage"));
    }

    #[test]
    fn inventory_area_is_apart_from_linked_objects() {
        // A linked object (and its types) opens with inventory.read; the area
        // needs browse.
        for operation in [
            Operation::Inventories,
            Operation::InventoryLayers,
            Operation::InventoryObject,
            Operation::InventoryObjectOccurrences,
            Operation::InventoryRelations,
            Operation::InventoryTypeRelations,
            Operation::InventoryObjectLinks,
            Operation::ChangeInventoryObjectLinks,
        ] {
            assert_eq!(ceiling(&operation), Some("inventory.read"));
        }
        for operation in [
            Operation::InventoryObjects,
            Operation::QueryInventoryObjects,
            Operation::InventoryListViews,
            Operation::ExportInventory,
        ] {
            assert_eq!(ceiling(&operation), Some("inventory.browse"));
        }
    }

    #[test]
    fn imports_need_their_own_permission() {
        // A diagram file or a hierarchy sheet needs catalog.import; creating a
        // diagram by hand keeps the catalog level alone.
        assert_eq!(ceiling(&Operation::ImportProcess), Some("catalog.import"));
        assert_eq!(ceiling(&Operation::ImportHierarchy), Some("catalog.import"));
        assert_eq!(ceiling(&Operation::CreateProcess), None);
        // A file given to an entry without diagram is an import too.
        assert_eq!(ceiling(&Operation::ImportDiagram), Some("catalog.import"));
        assert_eq!(ceiling(&Operation::CreateDiagram), None);
    }
}
