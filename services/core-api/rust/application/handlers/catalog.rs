use super::super::workspace::search_query;
use crate::modules::catalog::public as catalog;
use crate::modules::documents::public as documents;
use crate::modules::inventory::public as inventory;
use crate::modules::organization::public as org;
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
) -> Result<Value> {
    let Command {
        operation,
        target,
        input: v,
        query: q,
    } = command;
    let input = |name: &str| p.input(name, v.clone());
    match operation {
        Operation::ModelingGuidance => org::modeling_guidance(tx, a).await,
        Operation::SaveModelingGuidance => {
            org::save_modeling_guidance(tx, a, &input("modelingGuidance")?).await
        }
        Operation::ResponsibilityMode => org::responsibility_mode(tx, a).await,
        Operation::SaveResponsibilityMode => {
            org::save_responsibility_mode(tx, a, &input("responsibilityMode")?).await
        }
        Operation::Branding => org::branding(tx, a).await,
        Operation::SaveBranding => org::save_branding(tx, a, &input("organizationBranding")?).await,
        Operation::SaveLanguageSettings => {
            org::save_language_settings(tx, a, &input("languageSettings")?).await
        }
        Operation::SaveContentLanguages => {
            org::save_content_languages(tx, a, &input("contentLanguages")?).await
        }
        Operation::AccessRoles => org::access_roles(tx, a, &p.permissions()).await,
        Operation::CreateAccessRole => {
            org::save_access_role(
                tx,
                a,
                None,
                &p.typed("accessRoleInput", v.clone())?,
                &p.permissions(),
            )
            .await
        }
        Operation::UpdateAccessRole => {
            let role = target.id()?;
            org::save_access_role(
                tx,
                a,
                Some(role),
                &p.typed("accessRoleInput", v.clone())?,
                &p.permissions(),
            )
            .await
        }
        Operation::DeleteAccessRole => org::delete_access_role(tx, a, target.id()?).await,
        Operation::SetOrganizationModule => {
            org::set_module(tx, a, &input("organizationModuleInput")?).await
        }
        Operation::RenameOrganization => org::rename(tx, a, &input("organizationInput")?).await,
        Operation::Members => org::members(tx, a).await,
        Operation::AddMember => {
            org::add_member(
                tx,
                a,
                &p.typed("memberInput", v.clone())?,
                target.identity.as_ref(),
            )
            .await
        }
        Operation::MemberAuthentications => {
            org::member_authentications(tx, a, target.identity.as_ref()).await
        }
        Operation::SetMemberAuthentication => {
            let user = target.id()?;
            org::set_member_authentication(tx, a, user, target.identity.as_ref()).await
        }
        Operation::InstanceAdmins => org::instance_admins(tx, a, target.identity.as_ref()).await,
        Operation::SetInstanceAdmin => {
            org::set_instance_admin(tx, a, target.id()?, target.identity.as_ref()).await
        }
        Operation::SsoProvisioning => {
            let designated = target.identity.as_ref().and_then(|facts| {
                facts["designated"]
                    .as_str()
                    .and_then(|value| uuid::Uuid::parse_str(value).ok())
            });
            org::sso_provisioning(tx, a, target.identity.as_ref(), designated).await
        }
        Operation::SaveSsoProvisioning => {
            org::save_sso_provisioning(
                tx,
                a,
                &p.typed("ssoProvisioningInput", v.clone())?,
                target.identity.as_ref(),
            )
            .await
        }
        Operation::ChangeMember => {
            org::change_member(
                tx,
                a,
                target.id()?,
                Some(&p.typed("memberUpdate", v.clone())?),
            )
            .await
        }
        Operation::SetMemberActive => {
            org::set_member_active(tx, a, target.id()?, &p.typed("memberActive", v.clone())?).await
        }
        Operation::DeleteMember => org::change_member(tx, a, target.id()?, None).await,
        Operation::Roles => org::roles(tx, a).await,
        Operation::CreateRole => org::save_role(tx, a, None, &input("roleInput")?).await,
        Operation::UpdateRole => {
            org::save_role(tx, a, Some(target.id()?), &input("roleInput")?).await
        }
        Operation::DeleteRole => org::delete_role(tx, a, target.id()?).await,
        Operation::Overview => catalog::overview(tx, a).await,
        Operation::SearchProcesses => catalog::search(tx, a, &search_query(q)?).await,
        Operation::SearchCatalogs => catalog::page(tx, a, &p.input("listSearchInput", q)?).await,
        Operation::SearchMembers => org::member_page(tx, a, &p.input("listSearchInput", q)?).await,
        Operation::SearchRoles => org::role_page(tx, a, &p.input("listSearchInput", q)?).await,
        Operation::Catalogs => Ok(json!({"catalogs":catalog::list(tx,a).await?})),
        Operation::CreateCatalog => catalog::save(tx, a, None, &input("catalogInput")?).await,
        Operation::CatalogDetail => catalog::detail(tx, a, target.id()?).await,
        // Inventories this catalogue lists for its members, whatever their right to open
        // the Inventories area.
        Operation::CatalogInventoryScopes => {
            let scopes = catalog::browsable_scopes(tx, a, target.id()?).await?;
            inventory::link_scopes(tx, a, Some(&scopes)).await
        }
        Operation::CatalogInventoryObjects => {
            let scopes = catalog::browsable_scopes(tx, a, target.id()?).await?;
            let input = p.input("catalogInventoryObjectsInput", q)?;
            inventory::search_link_targets(tx, a, &input, Some(&scopes)).await
        }
        Operation::UpdateCatalog => {
            // A catalogue the actor does not manage refuses before its body is read.
            let id = target.id()?;
            catalog::access(tx, a, id, catalog::Level::Manage).await?;
            catalog::save(tx, a, Some(id), &input("catalogUpdate")?).await
        }
        Operation::DeleteCatalog => catalog::delete(tx, a, target.id()?).await,
        Operation::CatalogSubjects => catalog::directory(tx, a, target.id()?).await,
        Operation::CreateCategory => {
            catalog::category(tx, a, target.id()?, None, Some(&input("categoryInput")?)).await
        }
        Operation::UpdateCategory => {
            catalog::category(
                tx,
                a,
                target.id()?,
                Some(target.child()?),
                Some(&input("categoryInput")?),
            )
            .await
        }
        Operation::DeleteCategory => {
            catalog::category(tx, a, target.id()?, Some(target.child()?), None).await
        }
        Operation::OrderCategories => {
            catalog::category_order(tx, a, target.id()?, &input("categoryOrderInput")?).await
        }
        Operation::PlaceProcess => {
            catalog::placement(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("processPlacementInput")?,
            )
            .await
        }
        Operation::MoveProcess => {
            catalog::reorder(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("processPositionInput")?,
            )
            .await
        }
        Operation::GrantPermission => {
            catalog::grant(tx, a, target.id()?, None, Some(&input("permissionInput")?)).await
        }
        Operation::DeletePermission => {
            catalog::grant(tx, a, target.id()?, Some(target.child()?), None).await
        }
        Operation::GrantCategoryPermission => {
            let value = input("categoryPermissionInput")?;
            catalog::category_grant(tx, a, target.id()?, None, Some(&value)).await
        }
        Operation::DeleteCategoryPermission => {
            catalog::category_grant(tx, a, target.id()?, Some(target.child()?), None).await
        }
        Operation::CreateProcess => {
            let mut value = input("processCreationInput")?;
            // An archived diagram is read only: it gets its empty diagram first.
            let archived = value["diagram"] == true && value["status"] == "archived";
            if archived {
                value["status"] = serde_json::json!("draft");
            }
            let created = catalog::process(tx, a, target.id()?, None, Some(&value)).await?;
            // An entry created "without diagram" stays a plain catalogue row;
            // otherwise its (empty) diagram exists from the start.
            if value["diagram"] == true {
                documents::create_empty(tx, a, auth::uuid(&created["id"])?, p).await?;
            }
            if archived {
                catalog::archive_new(tx, a, auth::uuid(&created["id"])?).await?;
            }
            Ok(created)
        }
        Operation::UpdateProcess => {
            let update = input("processUpdate")?;
            // Archiving drops the draft first, while the diagram can still be written.
            if update["status"] == "archived" {
                let record = catalog::process_record(tx, a, target.child()?).await?;
                if record["status"] != "archived" {
                    catalog::require_archive(tx, a, target.child()?).await?;
                    documents::drop_draft(tx, a, target.child()?, p).await?;
                }
            }
            let value =
                catalog::process(tx, a, target.id()?, Some(target.child()?), Some(&update)).await?;
            // A renamed or re-described draft in approval moves its proposal (ADR 0043).
            documents::follow_draft(tx, a, target.child()?, p).await?;
            Ok(value)
        }
        Operation::DeleteProcess => {
            catalog::process(tx, a, target.id()?, Some(target.child()?), None).await
        }
        Operation::Favorite => {
            catalog::favorite(
                tx,
                a,
                target.id()?,
                target.child()?,
                input("favoriteInput")?["enabled"]
                    .as_bool()
                    .ok_or_else(Error::invalid)?,
            )
            .await
        }
        _ => Err(Error::new(404, "NOT_FOUND")),
    }
}
