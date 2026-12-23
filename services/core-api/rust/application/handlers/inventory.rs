use crate::modules::catalog::public as catalog;
use crate::modules::documents::public as documents;
use crate::modules::inventory::public as inventory;
use crate::{
    application::request::{Command, Operation},
    error::{Error, Result},
    infrastructure::database as db,
    modules::authorization::public as auth,
    protocol::Protocol,
};
use serde_json::Value;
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
        Operation::MetamodelPreset => inventory::preset(tx, a, p).await,
        Operation::InstallMetamodel => {
            input("metamodelInstallInput")?;
            inventory::install_preset(tx, a, p).await
        }
        Operation::InventoryLayers => inventory::layers(tx, a).await,
        Operation::OrderInventoryLayers => {
            inventory::order_layers(tx, a, &input("inventoryLayerOrderInput")?).await
        }
        Operation::SaveInventoryLayer => {
            inventory::save_layer(tx, a, target.id()?, &input("inventoryLayerInput")?).await
        }
        Operation::DeleteInventoryLayer => {
            inventory::delete_layer(tx, a, target.id()?, &input("inventoryDeleteInput")?).await
        }
        Operation::AssignInventoryLayer => {
            inventory::assign_layer(tx, a, target.id()?, &input("inventoryLayerAssignInput")?).await
        }
        Operation::Inventories => inventory::list(tx, a).await,
        Operation::SaveInventory => {
            let value = input("inventorySaveInput")?;
            for hooks in p.hooks() {
                hooks
                    .validate_inventory_definition(tx, a, target.id()?, &value["definition"])
                    .await?;
            }
            inventory::save_definition(tx, a, target.id()?, &value).await
        }
        Operation::CheckInventoryConversion => {
            inventory::conversion_check(tx, a, target.id()?, &input("inventorySaveInput")?).await
        }
        Operation::InventoryRelations => inventory::relations(tx, a).await,
        Operation::SaveInventoryRelation => {
            let value = input("inventoryRelationSaveInput")?;
            inventory::save_relation(tx, a, target.id()?, &value).await
        }
        Operation::CheckInventoryRelation => {
            let value = input("inventoryRelationSaveInput")?;
            inventory::check_relation(tx, a, target.id()?, &value).await
        }
        Operation::DeleteInventoryRelation => {
            inventory::delete_relation(tx, a, target.id()?, &input("inventoryDeleteInput")?).await
        }
        Operation::InventoryTypeRelations => {
            inventory::object_links(tx, a, target.id()?, None).await
        }
        Operation::InventoryObjectLinks => {
            inventory::object_links(tx, a, target.id()?, Some(target.child()?)).await
        }
        Operation::ChangeInventoryObjectLinks => {
            let value = input("inventoryLinksInput")?;
            inventory::change_links(tx, a, target.id()?, target.child()?, &value).await
        }
        Operation::DeleteInventory => {
            inventory::delete_definition(tx, a, target.id()?, &input("inventoryDeleteInput")?).await
        }
        Operation::InventoryAccess => inventory::access(tx, a, target.id()?).await,
        Operation::SaveInventoryAccess => {
            let key = target.id()?;
            let before = inventory::definition(tx, a, key).await?["linksOnly"] == true;
            let saved = inventory::save_access(tx, a, key, &input("inventoryAccessInput")?).await?;
            if !before && saved["linksOnly"] == true {
                catalog::close_browsing(tx, a, key).await?;
            }
            Ok(saved)
        }
        Operation::GrantInventoryPermission => {
            inventory::grant(
                tx,
                a,
                target.id()?,
                None,
                Some(&input("processPermissionInput")?),
            )
            .await
        }
        Operation::DeleteInventoryPermission => {
            inventory::grant(tx, a, target.id()?, Some(target.child()?), None).await
        }
        Operation::InventoryObjects => {
            let query = p.input("listSearchInput", q)?;
            inventory::page(p, tx, a, target.id()?, &query).await
        }
        Operation::QueryInventoryObjects => {
            let query = input("inventoryObjectsQueryInput")?;
            inventory::page(p, tx, a, target.id()?, &query).await
        }
        Operation::BulkInventoryObjects => {
            inventory::bulk(tx, a, target.id()?, &input("inventoryBulkInput")?).await
        }
        Operation::InventoryListViews => inventory::views(tx, a, target.id()?).await,
        Operation::SaveInventoryListView => {
            inventory::save_view(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("inventoryListViewInput")?,
            )
            .await
        }
        Operation::DeleteInventoryListView => {
            inventory::delete_view(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("inventoryDeleteInput")?,
            )
            .await
        }
        Operation::InventoryObject => inventory::object(tx, a, target.id()?, target.child()?).await,
        Operation::InventoryObjectOccurrences => {
            // The object must belong to that inventory; elements are filtered by process rights.
            inventory::object(tx, a, target.id()?, target.child()?).await?;
            documents::object_occurrences(tx, a, target.child()?).await
        }
        Operation::SaveInventoryObject => {
            inventory::save_object(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("inventoryObjectInput")?,
            )
            .await
        }
        Operation::DeleteInventoryObject => {
            inventory::delete_object(
                tx,
                a,
                target.id()?,
                target.child()?,
                &input("inventoryDeleteInput")?,
            )
            .await
        }
        Operation::ExportInventory => inventory::export(tx, a).await,
        Operation::ImportInventory => {
            inventory::import(tx, a, &input("inventoryImportInput")?).await
        }
        _ => Err(Error::new(404, "NOT_FOUND")),
    }
}
