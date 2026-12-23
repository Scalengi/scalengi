//! Typed use-case selection, separate from HTTP methods and paths.
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub(crate) enum Operation {
    Workspace,
    RecordViewAs,
    AuthenticationConfig,
    IdentityAdministration,
    OidcSettings,
    SaveOidcSettings,
    OidcStart,
    OidcCallback,
    LinkOidc,
    SecurityEvents,
    ExportSecurityEvents,
    SecurityRetention,
    SaveSecurityRetention,
    AccountSessions,
    CloseOtherSessions,
    CloseAccountSession,
    CloseMemberSessions,
    AccountSecondFactor,
    StartSecondFactor,
    ConfirmSecondFactor,
    RenewRecoveryCodes,
    DisableSecondFactor,
    MemberSecondFactor,
    ResetSecondFactor,
    SecondFactorSetting,
    SaveSecondFactorSetting,
    CreateOrganization,
    Preferences,
    RenameOrganization,
    ModelingGuidance,
    SaveModelingGuidance,
    ResponsibilityMode,
    SaveResponsibilityMode,
    Branding,
    SaveBranding,
    PublicBranding,
    PublicBrandingIcon,
    PublicBrandingLogo,
    Notifications,
    MarkNotificationRead,
    MarkNotificationsRead,
    UpdateStatus,
    AuditEvents,
    AuditRetention,
    SaveAuditRetention,
    ExportAuditEvents,
    SaveLanguageSettings,
    SaveContentLanguages,
    AccessRoles,
    CreateAccessRole,
    UpdateAccessRole,
    DeleteAccessRole,
    SetOrganizationModule,
    Members,
    AddMember,
    ChangeMember,
    SetMemberActive,
    MemberAuthentications,
    SetMemberAuthentication,
    InstanceAdmins,
    SetInstanceAdmin,
    SsoProvisioning,
    SaveSsoProvisioning,
    DeleteMember,
    Roles,
    CreateRole,
    UpdateRole,
    DeleteRole,
    Overview,
    SearchProcesses,
    SearchCatalogs,
    SearchMembers,
    SearchRoles,
    Catalogs,
    CreateCatalog,
    CatalogDetail,
    CatalogInventoryScopes,
    CatalogInventoryObjects,
    UpdateCatalog,
    DeleteCatalog,
    CatalogSubjects,
    CreateCategory,
    UpdateCategory,
    DeleteCategory,
    OrderCategories,
    PlaceProcess,
    MoveProcess,
    GrantPermission,
    DeletePermission,
    GrantCategoryPermission,
    DeleteCategoryPermission,
    CreateProcess,
    UpdateProcess,
    DeleteProcess,
    Favorite,
    Responsibilities,
    ResponsibilityMatrix,
    CanvasProjection,
    ValidationConfig,
    CatalogValidation,
    SaveCatalogValidation,
    PublicShares,
    CreatePublicShare,
    RevokePublicShare,
    PublicProcess,
    SaveResponsibilities,
    ResponsibilitySubjects,
    VersionElementLinks,
    ElementLinks,
    SaveElementLinks,
    LinkTargets,
    LinkScopes,
    LinkSources,
    RestoreProcessVersionPreview,
    RestoreProcessVersion,
    RemoveProcessVersion,
    ProcessDraft,
    SubmitProcessDraft,
    PublishProcessDraft,
    WithdrawProcessDraft,
    DecideProcessDraft,
    ProcessHistory,
    ProcessChanges,
    ProcessVersion,
    ProcessContext,
    ProcessSubjects,
    ProcessPermissions,
    GrantProcessPermission,
    DeleteProcessPermission,
    ImportProcess,
    ImportHierarchy,
    CreateDiagram,
    ImportDiagram,
    Snapshot,
    Commit,
    Journal,
    Resume,
    SearchElements,
    Neighborhood,
    Join,
    UpdatePresence,
    Leave,
    LiveFrame,
    HealthLive,
    HealthReady,
    Platform,
    Capabilities,
    OpenApi,
    Extensions,
    Login,
    Logout,
    Profile,
    Password,
    Feedbacks,
    CreateFeedback,
    FeedbackDetail,
    FeedbackSummary,
    ReplyFeedback,
    VoteFeedback,
    TreatFeedback,
    DeleteFeedbackMessage,
    FeedbackReportPreview,
    FeedbackReports,
    FeedbackReport,
    SaveFeedbackReport,
    DeleteFeedbackReport,
    MetamodelPreset,
    InstallMetamodel,
    InventoryLayers,
    OrderInventoryLayers,
    SaveInventoryLayer,
    DeleteInventoryLayer,
    AssignInventoryLayer,
    Inventories,
    SaveInventory,
    /// The objects a type change could not convert, before saving.
    CheckInventoryConversion,
    InventoryRelations,
    SaveInventoryRelation,
    CheckInventoryRelation,
    DeleteInventoryRelation,
    InventoryTypeRelations,
    InventoryObjectLinks,
    ChangeInventoryObjectLinks,
    DeleteInventory,
    InventoryAccess,
    SaveInventoryAccess,
    GrantInventoryPermission,
    DeleteInventoryPermission,
    InventorySource,
    SaveInventorySource,
    DeleteInventorySource,
    DiscoverInventorySource,
    PreviewInventorySource,
    SyncInventorySource,
    InventoryObjects,
    InventoryObject,
    InventoryObjectOccurrences,
    SaveInventoryObject,
    DeleteInventoryObject,
    QueryInventoryObjects,
    BulkInventoryObjects,
    InventoryListViews,
    SaveInventoryListView,
    DeleteInventoryListView,
    ExportInventory,
    ImportInventory,
    OdataTokens,
    CreateOdataToken,
    RevokeOdataToken,
    DeleteOdataToken,
    OrganizationOdataTokens,
    RevokeMemberOdataToken,
    /// Contributed by a compiled extension; never parsed from the Core manifest.
    #[serde(skip)]
    Extension(&'static crate::extension::ExtensionRoute),
}
impl Operation {
    /// Stable name used to select the response schema.
    pub fn name(self) -> Result<String> {
        if let Self::Extension(route) = self {
            return Ok(route.operation.clone());
        }
        match serde_json::to_value(self)? {
            serde_json::Value::String(name) => Ok(name),
            _ => Err(Error::internal()),
        }
    }
    pub fn required_modules(self) -> Vec<&'static str> {
        if let Self::Extension(route) = self {
            return route.modules.iter().map(String::as_str).collect();
        }
        self.core_modules().to_vec()
    }
    fn core_modules(self) -> &'static [&'static str] {
        match self {
            Self::MetamodelPreset
            | Self::InstallMetamodel
            | Self::InventoryLayers
            | Self::OrderInventoryLayers
            | Self::SaveInventoryLayer
            | Self::DeleteInventoryLayer
            | Self::AssignInventoryLayer
            | Self::Inventories
            | Self::SaveInventory
            | Self::CheckInventoryConversion
            | Self::InventoryRelations
            | Self::SaveInventoryRelation
            | Self::CheckInventoryRelation
            | Self::DeleteInventoryRelation
            | Self::InventoryTypeRelations
            | Self::InventoryObjectLinks
            | Self::ChangeInventoryObjectLinks
            | Self::DeleteInventory
            | Self::InventoryAccess
            | Self::SaveInventoryAccess
            | Self::GrantInventoryPermission
            | Self::DeleteInventoryPermission
            | Self::InventoryObjects
            | Self::InventoryObject
            | Self::InventoryObjectOccurrences
            | Self::SaveInventoryObject
            | Self::DeleteInventoryObject
            | Self::QueryInventoryObjects
            | Self::BulkInventoryObjects
            | Self::InventoryListViews
            | Self::SaveInventoryListView
            | Self::DeleteInventoryListView
            | Self::ExportInventory
            | Self::ImportInventory
            | Self::InventorySource
            | Self::SaveInventorySource
            | Self::DeleteInventorySource
            | Self::DiscoverInventorySource
            | Self::PreviewInventorySource
            | Self::SyncInventorySource => &["inventory"],
            Self::FeedbackReportPreview
            | Self::FeedbackReports
            | Self::FeedbackReport
            | Self::SaveFeedbackReport
            | Self::DeleteFeedbackReport
            | Self::Feedbacks
            | Self::CreateFeedback
            | Self::FeedbackDetail
            | Self::FeedbackSummary
            | Self::ReplyFeedback
            | Self::VoteFeedback
            | Self::TreatFeedback
            | Self::DeleteFeedbackMessage => &["feedback"],
            _ => &[],
        }
    }
    /// Governance and quota changes serialize with all scoped requests.
    pub fn exclusive_organization(self) -> bool {
        if let Self::Extension(route) = self {
            return route.writes && route.exclusive;
        }
        self.writes()
            && !matches!(
                self,
                Self::CreateFeedback
                    | Self::RecordViewAs
                    | Self::ReplyFeedback
                    | Self::VoteFeedback
                    | Self::TreatFeedback
                    | Self::DeleteFeedbackMessage
                    | Self::Join
                    | Self::UpdatePresence
                    | Self::Leave
                    | Self::UpdateProcess
                    | Self::Favorite
                    | Self::Commit
                    | Self::CreateOdataToken
                    | Self::RevokeOdataToken
                    | Self::DeleteOdataToken
                    | Self::RevokeMemberOdataToken
                    | Self::MarkNotificationRead
                    | Self::MarkNotificationsRead
            )
    }
    /// Writes that leave no audit event, each for its reason (ADR 0047). Any other
    /// write must write one, or say that nothing changed.
    pub fn unaudited(self) -> bool {
        matches!(
            self,
            // Live editing: presence is temporary, and the diagram's own history
            // records every committed change with its author.
            Self::Join
                | Self::Leave
                | Self::UpdatePresence
                | Self::Commit
                | Self::Resume
                // Personal choices: a favourite, a vote on a message, a notification read.
                | Self::Favorite
                | Self::VoteFeedback
                | Self::MarkNotificationRead
                | Self::MarkNotificationsRead
        )
    }
    /// Reads that leave the transaction of the request: a live stream follows a real
    /// session, an OData preview calls an outside service, and the others answer for the
    /// whole installation, which no access role or function opens.
    fn outside_view(self) -> bool {
        matches!(
            self,
            Self::LiveFrame
                | Self::DiscoverInventorySource
                | Self::PreviewInventorySource
                | Self::InstanceAdmins
                | Self::SsoProvisioning
        )
    }
    /// Whether the operation answers while an administrator views as someone else
    /// (ADR 0054). Every write is refused, so a new operation is refused until it is
    /// declared a read; the read-only transaction refuses the write of one that lies.
    pub fn admit_viewing(self) -> Result<()> {
        if self.writes() {
            return Err(Error::new(403, "VIEW_AS_READ_ONLY"));
        }
        if self.outside_view() {
            return Err(Error::new(403, "VIEW_AS_UNAVAILABLE"));
        }
        Ok(())
    }
    pub fn writes(self) -> bool {
        if let Self::Extension(route) = self {
            return route.writes;
        }
        !matches!(
            self,
            Self::Workspace
                | Self::AuthenticationConfig
                | Self::IdentityAdministration
                | Self::OidcSettings
                | Self::SecurityEvents
                | Self::ExportSecurityEvents
                | Self::SecurityRetention
                | Self::AccountSessions
                | Self::AccountSecondFactor
                | Self::MemberSecondFactor
                | Self::SecondFactorSetting
                | Self::OidcStart
                | Self::OidcCallback
                | Self::ModelingGuidance
                | Self::ResponsibilityMode
                | Self::Branding
                | Self::PublicBranding
                | Self::PublicBrandingIcon
                | Self::PublicBrandingLogo
                | Self::Notifications
                | Self::UpdateStatus
                | Self::AuditEvents
                | Self::AuditRetention
                | Self::AccessRoles
                | Self::Members
                | Self::MemberAuthentications
                | Self::InstanceAdmins
                | Self::SsoProvisioning
                | Self::Roles
                | Self::Overview
                | Self::SearchProcesses
                | Self::SearchCatalogs
                | Self::SearchMembers
                | Self::SearchRoles
                | Self::Catalogs
                | Self::CatalogDetail
                | Self::CatalogInventoryScopes
                | Self::CatalogInventoryObjects
                | Self::CatalogSubjects
                | Self::Responsibilities
                | Self::ResponsibilityMatrix
                | Self::CanvasProjection
                | Self::ValidationConfig
                | Self::CatalogValidation
                | Self::PublicShares
                | Self::PublicProcess
                | Self::ResponsibilitySubjects
                | Self::VersionElementLinks
                | Self::ElementLinks
                | Self::LinkTargets
                | Self::LinkScopes
                | Self::InventoryAccess
                | Self::InventorySource
                | Self::DiscoverInventorySource
                | Self::PreviewInventorySource
                | Self::LinkSources
                | Self::RestoreProcessVersionPreview
                | Self::ProcessDraft
                | Self::ProcessHistory
                | Self::ProcessChanges
                | Self::ProcessVersion
                | Self::ProcessContext
                | Self::ProcessSubjects
                | Self::ProcessPermissions
                | Self::Snapshot
                | Self::Journal
                | Self::SearchElements
                | Self::Neighborhood
                | Self::LiveFrame
                | Self::Feedbacks
                | Self::FeedbackDetail
                | Self::FeedbackSummary
                | Self::FeedbackReportPreview
                | Self::FeedbackReports
                | Self::FeedbackReport
                | Self::MetamodelPreset
                | Self::InventoryLayers
                | Self::Inventories
                | Self::CheckInventoryConversion
                | Self::InventoryRelations
                | Self::CheckInventoryRelation
                | Self::InventoryTypeRelations
                | Self::InventoryObjectLinks
                | Self::InventoryObjects
                | Self::InventoryObject
                | Self::InventoryObjectOccurrences
                | Self::QueryInventoryObjects
                | Self::InventoryListViews
                | Self::ExportInventory
                | Self::OdataTokens
                | Self::OrganizationOdataTokens
        )
    }
}
#[derive(Default)]
pub struct Target {
    pub id: Option<Uuid>,
    pub child: Option<Uuid>,
    pub element: Option<String>,
    /// Facts the HTTP layer read from the identity service for this request.
    /// Never parsed from the request itself.
    pub identity: Option<serde_json::Value>,
}
impl Target {
    pub fn id(&self) -> Result<Uuid> {
        self.id.ok_or_else(Error::invalid)
    }
    pub fn child(&self) -> Result<Uuid> {
        self.child.ok_or_else(Error::invalid)
    }
    pub fn element(&self) -> Result<&str> {
        self.element.as_deref().ok_or_else(Error::invalid)
    }
}

/// Validated transport selection; business validation and authorization remain in the application.
pub(crate) struct Command {
    pub operation: Operation,
    pub target: Target,
    pub input: serde_json::Value,
    pub query: serde_json::Value,
}
