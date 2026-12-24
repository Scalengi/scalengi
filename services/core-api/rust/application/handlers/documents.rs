use super::super::workspace::after;
use crate::domain::modeling;
use crate::modules::catalog::public as catalog;
use crate::modules::collaboration::public as collaboration;
use crate::modules::documents::public as documents;
use crate::modules::inventory::public as inventory;
use crate::{
    application::request::{Command, Operation},
    error::{Error, Result},
    infrastructure::database as db,
    modules::authorization::public as auth,
    protocol::Protocol,
};
use serde_json::{Value, json};
pub(super) async fn execute(
    p: &Protocol,
    tx: &mut db::Tx,
    a: &auth::Actor,
    command: Command,
    temporary: &crate::infrastructure::collaboration::Temporary,
    session: &crate::context::Session,
) -> Result<Value> {
    let Command {
        operation,
        target,
        input: v,
        query: q,
    } = command;
    let input = |name: &str| p.input(name, v.clone());
    match operation {
        Operation::Responsibilities => {
            documents::responsibilities(tx, a, target.id()?, target.element()?).await
        }
        Operation::ResponsibilityMatrix => {
            documents::responsibility_matrix(tx, a, target.id()?).await
        }
        Operation::CanvasProjection => documents::canvas_projection(tx, a, target.id()?).await,
        Operation::ValidationConfig => documents::validation_config(tx, a, target.id()?).await,
        Operation::CatalogValidation => documents::catalog_validation(tx, a, target.id()?).await,
        Operation::SaveCatalogValidation => {
            documents::save_catalog_validation(
                tx,
                a,
                target.id()?,
                &p.typed("catalogValidationInput", v)?,
            )
            .await
        }
        Operation::PublicShares => documents::public_shares(tx, a, target.id()?).await,
        Operation::CreatePublicShare => {
            documents::create_public_share(tx, a, target.id()?, &p.typed("publicShareInput", v)?)
                .await
        }
        Operation::RevokePublicShare => {
            documents::revoke_public_share(tx, a, target.id()?, target.child()?).await
        }
        Operation::SaveResponsibilities => {
            let value = documents::save_responsibilities(
                tx,
                a,
                target.id()?,
                target.element()?,
                &p.typed("responsibilitiesInput", v)?,
            )
            .await?;
            // A change of meaning during approval moves the proposal (ADR 0043).
            documents::follow_draft(tx, a, target.id()?, p).await?;
            Ok(value)
        }
        Operation::ResponsibilitySubjects => {
            documents::responsibility_subjects(tx, a, target.id()?).await
        }
        Operation::VersionElementLinks => {
            documents::version_element_links(
                tx,
                a,
                target.id()?,
                target.child()?,
                target.element()?,
            )
            .await
        }
        Operation::ElementLinks => {
            documents::element_links(tx, a, target.id()?, target.element()?).await
        }
        Operation::SaveElementLinks => {
            let value = documents::save_element_links(
                tx,
                a,
                target.id()?,
                target.element()?,
                &p.typed("processLinksInput", v)?,
            )
            .await?;
            // A change of meaning during approval moves the proposal (ADR 0043).
            documents::follow_draft(tx, a, target.id()?, p).await?;
            Ok(value)
        }
        Operation::LinkTargets => {
            let (_, editable) = catalog::process_access(tx, a, target.id()?, false).await?;
            let input = p.input("processLinkTargetsInput", q)?;
            if input["targetType"] == "inventory" {
                // Searching objects is for the people who link them; a reader sees the
                // objects already linked.
                if !editable {
                    return Err(Error::new(403, "FORBIDDEN"));
                }
                let allowed = catalog::inventory_scope(tx, a, target.id()?).await?;
                inventory::search_link_targets(tx, a, &input, allowed.as_deref()).await
            } else {
                catalog::search_link_targets(tx, a, &input).await
            }
        }
        // Catalogs or inventories offered as the first choice of a link.
        Operation::LinkScopes => {
            catalog::process_access(tx, a, target.id()?, false).await?;
            let input = p.input("processLinkScopesInput", q)?;
            if input["targetType"] == "inventory" {
                let allowed = catalog::inventory_scope(tx, a, target.id()?).await?;
                inventory::link_scopes(tx, a, allowed.as_deref()).await
            } else {
                catalog::link_scopes(tx, a).await
            }
        }
        // Elements of other diagrams that link to this one (its parents).
        Operation::LinkSources => documents::link_sources(tx, a, target.id()?).await,
        Operation::RestoreProcessVersionPreview => {
            documents::restore_preview(tx, a, target.id()?, target.child()?, p).await
        }
        Operation::RestoreProcessVersion => {
            let v: documents::VersionRestoreInput = p.typed("processVersionRestoreInput", v)?;
            if let Some(receipt) =
                documents::restoration_receipt(tx, a, target.id()?, target.child()?, &v).await?
            {
                return Ok(receipt);
            }
            collaboration::prepare_restore(tx, a, target.id()?, v.session_id).await?;
            // Extensions keep what they attach to restored occurrences consistent.
            let hooks = p.hooks();
            let mut retained = Vec::new();
            for hook in &hooks {
                retained.push(hook.prepare_version_restore(tx, a, target.id()?).await?);
            }
            let result =
                documents::restore_version(tx, a, target.id()?, target.child()?, &v, p).await?;
            for (hook, state) in hooks.iter().zip(retained) {
                hook.finish_version_restore(tx, a, target.id()?, state)
                    .await?;
            }
            // During approval the restored content becomes the proposal (ADR 0043).
            documents::follow_draft(tx, a, target.id()?, p).await?;
            Ok(result)
        }
        Operation::RemoveProcessVersion => {
            documents::remove_version(tx, a, target.id()?, target.child()?).await
        }
        Operation::ProcessDraft => documents::draft(tx, a, target.id()?, p).await,
        Operation::ProcessChanges => {
            documents::changes(
                tx,
                a,
                target.id()?,
                &p.input("processChangesQueryInput", q)?,
                p,
            )
            .await
        }
        Operation::ProcessHistory => {
            documents::history(tx, a, target.id()?, &p.input("listSearchInput", q)?, p).await
        }
        Operation::ProcessVersion => {
            documents::version(tx, a, target.id()?, target.child()?, p).await
        }
        Operation::SubmitProcessDraft
        | Operation::PublishProcessDraft
        | Operation::WithdrawProcessDraft => {
            let action = match operation {
                Operation::SubmitProcessDraft => documents::DraftAction::Submit,
                Operation::PublishProcessDraft => documents::DraftAction::Publish,
                _ => documents::DraftAction::Withdraw,
            };
            documents::draft_action(
                tx,
                a,
                target.id()?,
                action,
                &p.typed("processDraftInput", v)?,
                p,
            )
            .await
        }
        Operation::DecideProcessDraft => {
            let (action, decision) = p
                .typed::<documents::DraftDecisionInput>("processDraftDecisionInput", v)?
                .into_action();
            documents::draft_action(tx, a, target.id()?, action, &decision, p).await
        }
        Operation::ProcessContext => {
            let process = target.id()?;
            let mut context = catalog::process_context(tx, a, process, p).await?;
            // The versions button follows the history rule.
            context["history"] = serde_json::json!(documents::reads_history(tx, a, process).await?);
            // Whether the status is derived, and the actor's level.
            context["circuit"] =
                serde_json::json!(documents::circuit_enabled(tx, a, process).await?);
            context["level"] = serde_json::json!(catalog::process_level(tx, a, process).await?);
            context["owned"] =
                serde_json::json!(context["process"]["ownerId"] == a.user.to_string());
            // What the actor reads, and the published version.
            documents::describe_reading(tx, a, process, &mut context, p).await?;
            // Its name and description in the language of the page.
            crate::domain::translations::present(a.content.as_ref(), &mut context["process"]);
            Ok(context)
        }
        Operation::ProcessSubjects => catalog::process_directory(tx, a, target.id()?).await,
        Operation::ProcessPermissions => catalog::process_permissions(tx, a, target.id()?).await,
        Operation::GrantProcessPermission => {
            catalog::process_grant(
                tx,
                a,
                target.id()?,
                None,
                Some(&input("processPermissionInput")?),
            )
            .await
        }
        Operation::DeleteProcessPermission => {
            catalog::process_grant(tx, a, target.id()?, Some(target.child()?), None).await
        }
        Operation::ImportProcess => {
            let value = input("processImportInput")?;
            let catalog_id = target.id()?;
            let fingerprint =
                documents::fingerprint(&json!({"catalogId":catalog_id,"input":value}))?;
            let import: documents::ProcessImportInput = Protocol::read(value)?;
            if let Some(id) =
                catalog::import_receipt(tx, a, catalog_id, import.request_id, &fingerprint).await?
            {
                return Ok(json!({"id":id}));
            }
            let created=catalog::process(tx,a,catalog_id,None,Some(&json!({"name":import.name,"description":"","categoryId":import.category_id,"status":"draft","parentId":import.parent_id}))).await?;
            let id = auth::uuid(&created["id"])?;
            documents::import_new(tx, a, id, &import.document, p).await?;
            catalog::record_import(tx, a, id, import.request_id, &fingerprint).await?;
            Ok(created)
        }
        // A catalogue entry without a diagram gets one, blank or from a file;
        // it keeps its place, category and children.
        Operation::CreateDiagram => {
            documents::create_empty(tx, a, target.id()?, p).await?;
            auth::audit(tx, a, "process.diagram.created", target.id()?).await?;
            Ok(json!({"ok":true}))
        }
        Operation::ImportDiagram => {
            let documents::DiagramImportInput { mut document } =
                p.typed("diagramImportInput", v)?;
            let id = target.id()?;
            documents::create_empty(tx, a, id, p).await?;
            // The entry keeps its name: the file's title does not rename it.
            let name = documents::snapshot(tx, a, id, true, p).await?["document"]["title"].clone();
            document
                .as_object_mut()
                .ok_or_else(Error::invalid)?
                .insert("title".into(), name);
            documents::import_new(tx, a, id, &document, p).await?;
            Ok(json!({"ok":true}))
        }
        Operation::ImportHierarchy => {
            import_hierarchy(tx, a, target.id()?, input("hierarchyImportInput")?, p).await
        }
        Operation::Snapshot => documents::reader_snapshot(tx, a, target.id()?, p).await,
        Operation::Commit => {
            let value =
                collaboration::commit(tx, a, target.id()?, &input("collaborationCommitInput")?, p)
                    .await?;
            documents::follow_draft(tx, a, target.id()?, p).await?;
            Ok(value)
        }
        Operation::Journal => documents::journal(tx, a, target.id()?, after(&q)?).await,
        Operation::Resume => {
            documents::resume(
                tx,
                a,
                target.id()?,
                &input("modelingResumeInput")?["ids"],
                p,
            )
            .await
        }
        Operation::SearchElements => {
            let mut query = p.input("modelingElementsQueryInput", q)?;
            let limit = query["limit"].as_u64().unwrap_or(50);
            if !(1..=100).contains(&limit) {
                return Err(Error::invalid());
            }
            query["limit"] = json!(limit);
            if query.get("propertyKey").is_some() != query.get("propertyValue").is_some() {
                return Err(Error::invalid());
            }
            documents::search(tx, a, target.id()?, &query).await
        }
        Operation::Neighborhood => {
            if !modeling::identifier(target.element()?) {
                return Err(Error::invalid());
            }
            documents::neighborhood(tx, a, target.id()?, target.element()?).await
        }
        Operation::Join => {
            input("collaborationJoinInput")?;
            collaboration::join(tx, a, target.id()?, &session.user.display_name).await
        }
        Operation::UpdatePresence => {
            collaboration::update(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("collaborationUpdateInput")?,
                p,
                temporary,
            )
            .await
        }
        Operation::Leave => collaboration::leave(tx, a, target.id()?, target.child()?).await,
        _ => Err(Error::new(404, "NOT_FOUND")),
    }
}

/// A hierarchy read from a spreadsheet, created in the request's single
/// transaction, so a refused node leaves the catalog as it was. Every creation goes
/// through the same functions, rights and checks as one made by hand.
async fn import_hierarchy(
    tx: &mut db::Tx,
    a: &auth::Actor,
    catalog_id: uuid::Uuid,
    value: Value,
    p: &Protocol,
) -> Result<Value> {
    let fingerprint = documents::fingerprint(&json!({"catalogId":catalog_id,"input":value}))?;
    let import: documents::HierarchyImportInput = Protocol::read(value)?;
    // Replaying a finished import creates nothing more.
    if catalog::import_receipt(tx, a, catalog_id, import.request_id, &fingerprint)
        .await?
        .is_some()
    {
        return Ok(json!({"categories":0,"diagrams":0,"documents":0}));
    }
    // The import tab is for Gérer, and a line pointing outside the
    // catalogue is refused rather than skipped.
    catalog::access(tx, a, catalog_id, catalog::Level::Manage).await?;
    let reused_categories = import.categories.iter().filter_map(|c| c.existing_id);
    let reused_entries = import.nodes.iter().filter_map(|n| n.existing_id);
    for (table, reused) in [
        ("categories", reused_categories.collect::<Vec<_>>()),
        ("processes", reused_entries.collect()),
    ] {
        for existing in reused {
            let known = db::rows(
                tx,
                db::Statement::new("SELECT id FROM ")
                    .push(table)
                    .push(" WHERE org_id=$1 AND catalog_id=$2 AND id=$3"),
                &[db::id(a.org), db::id(catalog_id), db::id(existing)],
            )
            .await?;
            if known.is_empty() {
                return Err(Error::new(409, "HIERARCHY_LINE_REFUSED"));
            }
        }
    }
    let mut categories = Vec::with_capacity(import.categories.len());
    let mut created_categories = 0;
    for category in &import.categories {
        if let Some(existing) = category.existing_id {
            categories.push(existing);
        } else {
            let created = catalog::category(
                tx,
                a,
                catalog_id,
                None,
                Some(&json!({"name":category.name,"description":""})),
            )
            .await?;
            created_categories += 1;
            categories.push(auth::uuid(&created["id"])?);
        }
    }
    let mut ids: Vec<uuid::Uuid> = Vec::with_capacity(import.nodes.len());
    let (mut diagrams, mut imported) = (0, 0);
    let mut first: Option<uuid::Uuid> = None;
    let position =
        |index: documents::Whole| usize::try_from(index.get()).map_err(|_| Error::invalid());
    for node in import.nodes {
        let parent = match node.parent {
            // `ids` holds the nodes before this one only: a parent always comes first.
            Some(parent) => Some(*ids.get(position(parent)?).ok_or_else(Error::invalid)?),
            None => None,
        };
        let category = match node.category {
            // A sub-diagram takes the category of its parent.
            Some(_) if parent.is_some() => return Err(Error::invalid()),
            Some(category) => Some(
                *categories
                    .get(position(category)?)
                    .ok_or_else(Error::invalid)?,
            ),
            None => None,
        };
        if let Some(existing) = node.existing_id {
            // Reused as it is: neither renamed, moved nor overwritten.
            if node.document.is_some() {
                return Err(Error::invalid());
            }
            ids.push(existing);
            continue;
        }
        let created = catalog::process(
            tx,
            a,
            catalog_id,
            None,
            Some(&json!({
                "name":node.name,
                "description":node.description,
                "categoryId":category,
                "status":"draft",
                "parentId":parent,
            })),
        )
        .await?;
        let id = auth::uuid(&created["id"])?;
        diagrams += 1;
        if let Some(document) = node.document {
            documents::import_new(tx, a, id, &document, p).await?;
            imported += 1;
        }
        first.get_or_insert(id);
        ids.push(id);
    }
    if let Some(first) = first {
        catalog::record_import(tx, a, first, import.request_id, &fingerprint).await?;
    }
    let counts = json!({"categories":created_categories,"diagrams":diagrams,"documents":imported});
    if created_categories + diagrams > 0 {
        auth::audit_detail(
            tx,
            a,
            "catalog.hierarchy.imported",
            catalog_id,
            None,
            counts.clone(),
        )
        .await?;
    } else {
        auth::audit_unchanged(tx).await?;
    }
    Ok(counts)
}
