//! Typed inputs of the document writes: approval workflows, the draft and its
//! publication, restorations, public links, element links, responsibilities and imports.
//! The protocol checks each input against its contract schema first
//! (`Protocol::typed`); these types then carry it into the domain. A diagram stays a
//! `Value`: its shape belongs to the modeling package.
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use uuid::Uuid;

/// Largest integer the contracts allow, the largest one JavaScript holds exactly.
pub(super) const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// An integer of a contract. JSON Schema counts `3.0` as one, serde does not: reading it
/// as a plain `i64` would turn a valid input into an internal error.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct Whole(i64);
impl Whole {
    pub(crate) fn get(self) -> i64 {
        self.0
    }
}
impl<'de> Deserialize<'de> for Whole {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let number = serde_json::Number::deserialize(deserializer)?;
        number
            .as_i64()
            .or_else(|| {
                number
                    .as_f64()
                    .filter(|n| n.fract() == 0.0 && n.abs() <= MAX_SAFE_INTEGER as f64)
                    .map(|n| n as i64)
            })
            .map(Self)
            .ok_or_else(|| serde::de::Error::custom("integer expected"))
    }
}
impl Serialize for Whole {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_i64(self.0)
    }
}

/// Who a responsibility or an approval step names: a member or a function.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SubjectType {
    User,
    Role,
}
impl SubjectType {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Role => "role",
        }
    }
}

/// `catalogValidationInput`: the approval workflows of a catalog and who follows which.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CatalogValidationInput {
    pub(crate) revision: Whole,
    pub(crate) default_workflow_id: Option<Uuid>,
    pub(crate) workflows: Vec<Workflow>,
    pub(crate) categories: Vec<CategoryWorkflow>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Workflow {
    pub(crate) id: Uuid,
    pub(crate) name: String,
    pub(crate) steps: Vec<Step>,
    #[serde(default)]
    pub(crate) author_can_validate: bool,
    #[serde(default)]
    pub(crate) multi_step_validator: bool,
    #[serde(default)]
    pub(crate) parallel: bool,
}
/// Stored as it is written here, then frozen in each review round.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Step {
    pub(crate) name: String,
    pub(crate) validators: Vec<Subject>,
    /// Left out of the stored step when the caller left it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) backups: Option<Vec<Subject>>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Subject {
    pub(crate) subject_type: SubjectType,
    pub(crate) subject_id: Uuid,
}
/// A category that follows a workflow of its own, or none.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CategoryWorkflow {
    pub(crate) category_id: Uuid,
    pub(crate) workflow_id: Option<Uuid>,
}

/// What a person does with a draft or its proposal.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum DraftAction {
    Submit,
    Publish,
    Withdraw,
    Approve,
    Reject,
}
impl DraftAction {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Submit => "submit",
            Self::Publish => "publish",
            Self::Withdraw => "withdraw",
            Self::Approve => "approve",
            Self::Reject => "reject",
        }
    }
}
/// `processDraftInput`: submits, publishes or withdraws the draft.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DraftInput {
    pub(crate) request_id: Option<Uuid>,
    pub(crate) state_version: Option<Whole>,
    pub(crate) version_id: Option<Uuid>,
    pub(crate) reason: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Decision {
    Approve,
    Reject,
}
/// `processDraftDecisionInput`: a validator approves or refuses the proposal.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DraftDecisionInput {
    action: Decision,
    state_version: Whole,
    version_id: Option<Uuid>,
    reason: String,
}
impl DraftDecisionInput {
    /// The same command as the other draft actions; a decision has no request to replay.
    pub(crate) fn into_action(self) -> (DraftAction, DraftInput) {
        (
            match self.action {
                Decision::Approve => DraftAction::Approve,
                Decision::Reject => DraftAction::Reject,
            },
            DraftInput {
                request_id: None,
                state_version: Some(self.state_version),
                version_id: self.version_id,
                reason: self.reason,
            },
        )
    }
}

/// The revisions a frozen copy is taken from. Its fingerprint tells a retried request
/// from a reused one, so the serialized names are part of the stored data.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VersionCapture {
    pub(crate) request_id: Uuid,
    pub(crate) document_revision: i64,
    pub(crate) process_version: i64,
    pub(crate) responsibility_revision: i64,
    pub(crate) link_revision: i64,
}

/// `processVersionRestoreInput`: brings an earlier version back. Serialized into the
/// fingerprint of the request, like `VersionCapture`.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct VersionRestoreInput {
    pub(crate) document_revision: Whole,
    pub(crate) process_version: Whole,
    pub(crate) responsibility_revision: Whole,
    pub(crate) link_revision: Whole,
    pub(crate) request_id: Uuid,
    pub(crate) session_id: Uuid,
    pub(crate) reason: String,
}
impl VersionRestoreInput {
    /// The backup copy taken just before the restoration, under a request of its own.
    pub(crate) fn backup(&self) -> VersionCapture {
        VersionCapture {
            request_id: Uuid::new_v4(),
            document_revision: self.document_revision.get(),
            process_version: self.process_version.get(),
            responsibility_revision: self.responsibility_revision.get(),
            link_revision: self.link_revision.get(),
        }
    }
}

/// `publicShareInput`: a public link to the published version.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicShareInput {
    pub(crate) expires_in_days: Whole,
}

/// `responsibilitiesInput`: every responsibility held directly by one element.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ResponsibilitiesInput {
    pub(crate) revision: Whole,
    pub(crate) assignments: Vec<Assignment>,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Assignment {
    #[serde(rename = "type")]
    pub(crate) kind: ResponsibilityType,
    pub(crate) subject_type: SubjectType,
    pub(crate) subject_id: Uuid,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ResponsibilityType {
    Executor,
    Supervisor,
    Improver,
    Viewer,
}
impl ResponsibilityType {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Executor => "executor",
            Self::Supervisor => "supervisor",
            Self::Improver => "improver",
            Self::Viewer => "viewer",
        }
    }
}

/// `processLinksInput`: every link of one element.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ElementLinksInput {
    pub(crate) revision: Whole,
    pub(crate) links: Vec<ElementLink>,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum LinkTarget {
    Process,
    Inventory,
    External,
}
/// Serialized without the fields the link does not hold, like the stored copies.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ElementLink {
    pub(crate) target_type: LinkTarget,
    pub(crate) target_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) target_element_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) url: Option<String>,
}

/// `processImportInput`: a new entry whose diagram comes from a file.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProcessImportInput {
    pub(crate) request_id: Uuid,
    pub(crate) name: String,
    pub(crate) document: Value,
    pub(crate) parent_id: Option<Uuid>,
    pub(crate) category_id: Option<Uuid>,
}
/// `diagramImportInput`: a file for an existing entry without a diagram.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DiagramImportInput {
    pub(crate) document: Value,
}
/// `hierarchyImportInput`: categories, then entries, each parent before its children.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HierarchyImportInput {
    pub(crate) request_id: Uuid,
    pub(crate) categories: Vec<HierarchyCategory>,
    pub(crate) nodes: Vec<HierarchyNode>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HierarchyCategory {
    pub(crate) name: String,
    pub(crate) existing_id: Option<Uuid>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HierarchyNode {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) description: String,
    /// Position in `categories`.
    pub(crate) category: Option<Whole>,
    /// Position in `nodes`.
    pub(crate) parent: Option<Whole>,
    pub(crate) existing_id: Option<Uuid>,
    pub(crate) document: Option<Value>,
}

#[cfg(test)]
mod tests {
    use super::{
        CatalogValidationInput, DraftAction, DraftDecisionInput, DraftInput, ElementLinksInput,
        HierarchyImportInput, ProcessImportInput, PublicShareInput, ResponsibilitiesInput,
        VersionCapture, VersionRestoreInput,
    };
    use crate::protocol::Protocol;
    use serde_json::{Value, json};
    use uuid::Uuid;

    type Checked = Result<(), Box<dyn std::error::Error>>;
    const ID: &str = "8f0c1f8e-8e0a-4b44-9a43-1f1f6b4b7c11";

    fn typed<T: serde::de::DeserializeOwned>(
        name: &str,
        value: Value,
    ) -> Result<T, Box<dyn std::error::Error>> {
        let protocol = Protocol::load().map_err(|e| e.code.to_string())?;
        Ok(protocol
            .typed(name, value)
            .map_err(|e| e.code.to_string())?)
    }

    #[test]
    fn every_smallest_valid_input_reads() -> Checked {
        let circuit: CatalogValidationInput = typed(
            "catalogValidationInput",
            json!({"revision":0,"defaultWorkflowId":null,"workflows":[]}),
        )?;
        assert!(circuit.categories.is_empty());
        let draft: DraftInput = typed("processDraftInput", json!({}))?;
        assert!(draft.request_id.is_none() && draft.reason.is_empty());
        let import: ProcessImportInput = typed(
            "processImportInput",
            json!({"requestId":ID,"name":" Order ","document":null}),
        )?;
        assert_eq!(import.name, "Order");
        assert!(import.document.is_null() && import.category_id.is_none());
        let hierarchy: HierarchyImportInput = typed(
            "hierarchyImportInput",
            json!({"requestId":ID,"categories":[{"name":"Sales"}],"nodes":[{"name":"Order","document":null}]}),
        )?;
        let node = hierarchy.nodes.first().ok_or("node expected")?;
        assert!(node.description.is_empty() && node.document.is_none() && node.parent.is_none());
        typed::<ResponsibilitiesInput>(
            "responsibilitiesInput",
            json!({"revision":0,"assignments":[{"type":"improver","subjectType":"role","subjectId":ID}]}),
        )?;
        Ok(())
    }

    #[test]
    fn a_whole_number_written_with_a_decimal_point_is_an_integer() -> Checked {
        let share: PublicShareInput = typed(
            "publicShareInput",
            serde_json::from_str(r#"{"expiresInDays":7.0}"#)?,
        )?;
        assert_eq!(share.expires_in_days.get(), 7);
        assert!(serde_json::from_value::<PublicShareInput>(json!({"expiresInDays":7.5})).is_err());
        Ok(())
    }

    #[test]
    fn a_decision_becomes_a_draft_action() -> Checked {
        let decision: DraftDecisionInput = typed(
            "processDraftDecisionInput",
            json!({"action":"reject","stateVersion":2,"versionId":ID,"reason":"No"}),
        )?;
        let (action, input) = decision.into_action();
        assert!(action == DraftAction::Reject);
        assert_eq!(input.version_id.map(|v| v.to_string()).as_deref(), Some(ID));
        assert_eq!(input.state_version.map(super::Whole::get), Some(2));
        assert_eq!(input.reason, "No");
        Ok(())
    }

    /// Steps and links are stored as they were received: no field added, none lost.
    #[test]
    fn stored_steps_and_links_keep_their_shape() -> Checked {
        let subject = json!({"subjectType":"user","subjectId":ID});
        let steps = json!([
            {"name":" Quality ","validators":[subject]},
            {"name":"Sales","validators":[subject],"backups":[]},
            {"name":"Board","validators":[subject],"backups":[{"subjectType":"role","subjectId":ID}]},
        ]);
        let circuit: CatalogValidationInput = typed(
            "catalogValidationInput",
            json!({"revision":0,"defaultWorkflowId":ID,"workflows":[{"id":ID,"name":"Main","steps":steps}]}),
        )?;
        let workflow = circuit.workflows.first().ok_or("workflow expected")?;
        assert_eq!(json!(workflow.steps), steps);
        assert!(!workflow.parallel);
        let links = json!([
            {"targetType":"process","targetId":ID,"targetElementId":"task-1"},
            {"targetType":"inventory","targetId":ID},
            {"targetType":"external","targetId":ID,"label":"Form","url":"HTTPS://example.org/A"},
        ]);
        let input: ElementLinksInput =
            typed("processLinksInput", json!({"revision":4,"links":links}))?;
        assert_eq!(json!(input.links), links);
        Ok(())
    }

    /// Stored fingerprints hash these exact fields: a retry sent across an upgrade must
    /// still be recognised.
    #[test]
    fn fingerprinted_inputs_serialize_as_received() -> Checked {
        let restore = json!({
            "documentRevision":3,"processVersion":2,"responsibilityRevision":0,
            "linkRevision":1,"requestId":ID,"sessionId":ID,"reason":" Back ",
        });
        let input: VersionRestoreInput = typed("processVersionRestoreInput", restore.clone())?;
        assert_eq!(serde_json::to_value(&input)?, restore);
        let capture = VersionCapture {
            request_id: Uuid::parse_str(ID)?,
            ..input.backup()
        };
        assert_eq!(
            serde_json::to_value(&capture)?,
            json!({
                "documentRevision":3,"processVersion":2,"responsibilityRevision":0,
                "linkRevision":1,"requestId":ID,
            })
        );
        Ok(())
    }

    #[test]
    fn unknown_fields_and_values_are_refused() {
        for value in [
            json!({"revision":0,"assignments":[{"type":"owner","subjectType":"user","subjectId":ID}]}),
            json!({"revision":0,"assignments":[],"force":true}),
        ] {
            assert!(serde_json::from_value::<ResponsibilitiesInput>(value).is_err());
        }
    }
}
