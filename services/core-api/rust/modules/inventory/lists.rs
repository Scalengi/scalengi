//! Saved list views and bulk changes of an inventory (ADR 0034).
use super::list_query;
use super::public::{definition, delete_object, object, save_object};
use super::scopes;
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Tx, id, json, text},
    modules::authorization::public::{self as auth, Actor, uuid},
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

const VIEWS: &str = "SELECT id,inventory_id AS \"inventoryId\",name,visibility,settings,\
                     owner_id=$3 AS owned,version,updated_at AS \"updatedAt\" \
                     FROM inventory_list_views \
                     WHERE org_id=$1 AND inventory_id=$2";

/// The views the actor may read: their own and those shared with the organization (RLS).
pub(crate) async fn views(tx: &mut Tx, a: &Actor, inventory: Uuid) -> Result<Value> {
    definition(tx, a, inventory).await?;
    let rows = db::rows(
        tx,
        db::Statement::new(VIEWS).push(" ORDER BY lower(name),id LIMIT 200"),
        &[id(a.org), id(inventory), id(a.user)],
    )
    .await?;
    Ok(json!({ "views": rows }))
}

/// Settings are checked against the current definition, like a query.
fn validate(d: &Value, settings: &Value) -> Result<()> {
    list_query::filters(d, settings, &mut Vec::new())?;
    list_query::order(d, settings, &mut Vec::new())?;
    // Attributes and the two date columns, as in a query.
    let keys: HashSet<&str> = d["attributes"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .filter_map(|attribute| attribute["key"].as_str())
        .chain(["updatedAt", "createdAt"])
        .collect();
    // Nested defaults are not filled by the protocol: an absent list is empty.
    let columns = match &settings["columns"] {
        Value::Null => return Ok(()),
        value => value.as_array().ok_or_else(Error::invalid)?,
    };
    if columns
        .iter()
        .any(|column| column.as_str().is_none_or(|key| !keys.contains(key)))
    {
        return Err(Error::invalid());
    }
    Ok(())
}

async fn current(tx: &mut Tx, a: &Actor, inventory: Uuid, key: Uuid) -> Result<Option<Value>> {
    Ok(db::rows(
        tx,
        db::Statement::new(VIEWS).push(" AND id=$4"),
        &[id(a.org), id(inventory), id(a.user), id(key)],
    )
    .await?
    .into_iter()
    .next())
}

fn owned_version(view: &Value, expected: &Value) -> Result<()> {
    if view["owned"] != true {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    if view["version"] != *expected {
        return Err(Error::new(409, "LIST_VIEW_VERSION_CONFLICT"));
    }
    Ok(())
}

/// A shared view is visible to every member: sharing needs `inventory.configure` (D2).
pub(crate) async fn save_view(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    let d = definition(tx, a, inventory).await?;
    validate(&d, &v["settings"])?;
    let visibility = string(v, "visibility")?;
    if visibility == "organization" {
        a.require("inventory.configure")?;
    }
    let params = [
        id(a.org),
        id(inventory),
        id(a.user),
        id(key),
        text(string(v, "name")?),
        text(visibility),
        json(&v["settings"]),
    ];
    match current(tx, a, inventory, key).await? {
        Some(view) => {
            owned_version(&view, &v["expectedVersion"])?;
            if visibility != "organization" && scopes::used(tx, a, key).await? {
                return Err(Error::new(409, "LIST_VIEW_IN_USE"));
            }
            db::execute(
                tx,
                "UPDATE inventory_list_views \
                 SET name=$5,visibility=$6,settings=$7,version=version+1,\
                 updated_at=clock_timestamp() \
                 WHERE org_id=$1 AND inventory_id=$2 AND owner_id=$3 AND id=$4",
                &params,
            )
            .await?;
        }
        None => {
            if !v["expectedVersion"].is_null() {
                return Err(Error::new(409, "LIST_VIEW_VERSION_CONFLICT"));
            }
            db::execute(
                tx,
                "INSERT INTO inventory_list_views(org_id,inventory_id,owner_id,id,name,\
                 visibility,settings) \
                 VALUES($1,$2,$3,$4,$5,$6,$7)",
                &params,
            )
            .await?;
        }
    }
    auth::audit_detail(
        tx,
        a,
        "inventory.list_view.saved",
        key,
        None,
        json!({"name":v["name"],"visibility":v["visibility"]}),
    )
    .await?;
    current(tx, a, inventory, key)
        .await?
        .ok_or_else(Error::internal)
}

pub(crate) async fn delete_view(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    let view = current(tx, a, inventory, key)
        .await?
        .ok_or_else(|| Error::new(404, "NOT_FOUND"))?;
    owned_version(&view, &v["expectedVersion"])?;
    if scopes::used(tx, a, key).await? {
        return Err(Error::new(409, "LIST_VIEW_IN_USE"));
    }
    db::execute(
        tx,
        "DELETE FROM inventory_list_views \
         WHERE org_id=$1 AND inventory_id=$2 AND owner_id=$3 AND id=$4",
        &[id(a.org), id(inventory), id(a.user), id(key)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "inventory.list_view.deleted",
        key,
        view["name"].as_str(),
        Value::Null,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

/// One field set on, or one deletion of, up to 100 objects in the same transaction: a
/// single version conflict or invalid value cancels everything. Each object goes through
/// the same save or delete checks as alone.
pub(crate) async fn bulk(tx: &mut Tx, a: &Actor, inventory: Uuid, v: &Value) -> Result<Value> {
    // Each object is checked by its own save or delete; refuse at once otherwise.
    super::public::editable(tx, a, inventory).await?;
    let items = v["items"].as_array().ok_or_else(Error::invalid)?;
    let ids = items
        .iter()
        .map(|item| uuid(&item["id"]))
        .collect::<Result<Vec<_>>>()?;
    if ids.is_empty() || ids.len() > 100 || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(Error::invalid());
    }
    let delete = v["delete"] == true;
    let set = v["set"].as_object();
    if delete == set.is_some() || set.is_some_and(|fields| fields.len() != 1) {
        return Err(Error::invalid());
    }
    for (item, key) in items.iter().zip(ids) {
        let expected = json!({ "expectedVersion": item["expectedVersion"] });
        if let Some(fields) = set {
            let current = object(tx, a, inventory, key).await?;
            let mut values = current["values"]
                .as_object()
                .ok_or_else(Error::internal)?
                .clone();
            values.extend(fields.clone());
            let input = json!({ "values": values, "expectedVersion": item["expectedVersion"] });
            save_object(tx, a, inventory, key, &input).await?;
        } else {
            delete_object(tx, a, inventory, key, &expected).await?;
        }
    }
    Ok(json!({ "count": items.len() }))
}
