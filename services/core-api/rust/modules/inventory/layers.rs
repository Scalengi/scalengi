//! Metamodel layers of an organization: ordered groups of inventory types.
//! A type belongs to one layer at most; deleting a layer keeps its types. One version on
//! the organization covers layers and assignments; writes hold the exclusive organization
//! lock like every other metamodel write.
use super::public::writable;
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::authorization::public::{self as auth, Actor, uuid},
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

const LIMIT: usize = 20;
const LAYERS: &str = "SELECT l.id,l.label,COALESCE((SELECT jsonb_agg(d.id \
                      ORDER BY lower(d.name),d.id) FROM inventory_definitions d \
                      WHERE d.org_id=l.org_id AND d.layer_id=l.id),'[]'::jsonb) AS \"typeIds\" \
                      FROM inventory_layers l \
                      WHERE l.org_id=$1 \
                      ORDER BY l.position,l.id";

/// Layers in their order, with the types the reader may see (row-level security).
pub(crate) async fn layers(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let layers = db::rows(tx, LAYERS, &[id(a.org)]).await?;
    let version = db::one(
        tx,
        "SELECT inventory_layers_version AS version FROM organizations WHERE id=$1",
        &[id(a.org)],
    )
    .await?;
    Ok(json!({"layers":layers,"version":version["version"],"canEdit":a.can("metamodel.manage")}))
}

async fn checked(tx: &mut Tx, a: &Actor, input: &Value) -> Result<()> {
    a.require("metamodel.manage")?;
    let current = db::one(
        tx,
        "SELECT inventory_layers_version AS version FROM organizations WHERE id=$1",
        &[id(a.org)],
    )
    .await?;
    if current["version"] != input["expectedVersion"] {
        return Err(Error::new(409, "INVENTORY_LAYERS_VERSION_CONFLICT"));
    }
    Ok(())
}

async fn changed(tx: &mut Tx, a: &Actor, action: &str, key: Uuid) -> Result<Value> {
    changed_with(tx, a, action, key, Value::Null).await
}
async fn changed_with(
    tx: &mut Tx,
    a: &Actor,
    action: &str,
    key: Uuid,
    details: Value,
) -> Result<Value> {
    db::execute(
        tx,
        "UPDATE organizations \
         SET inventory_layers_version=inventory_layers_version+1 \
         WHERE id=$1",
        &[id(a.org)],
    )
    .await?;
    auth::audit_detail(tx, a, action, key, None, details).await?;
    layers(tx, a).await
}

async fn existing(tx: &mut Tx, a: &Actor) -> Result<Vec<Value>> {
    db::rows(
        tx,
        "SELECT id,label FROM inventory_layers WHERE org_id=$1 ORDER BY position,id",
        &[id(a.org)],
    )
    .await
}

fn label(input: &Value) -> Result<String> {
    let label = string(input, "label")?.trim();
    if label.is_empty() || label.chars().count() > 120 {
        return Err(Error::invalid());
    }
    Ok(label.to_owned())
}

fn same_label(layer: &Value, label: &str) -> bool {
    layer["label"]
        .as_str()
        .is_some_and(|current| current.to_lowercase() == label.to_lowercase())
}

async fn insert(tx: &mut Tx, a: &Actor, key: Uuid, label: &str, count: usize) -> Result<()> {
    if count >= LIMIT {
        return Err(Error::new(409, "INVENTORY_LAYER_LIMIT"));
    }
    db::execute(
        tx,
        // After the last one: positions may have gaps (copy of a partial model).
        "INSERT INTO inventory_layers(org_id,id,label,position) \
         SELECT $1,$2,$3,COALESCE(max(position)+1,0) \
         FROM inventory_layers \
         WHERE org_id=$1",
        &[id(a.org), id(key), text(label)],
    )
    .await?;
    Ok(())
}

/// Creates the layer `key` at the end, or renames it. Labels are unique, ignoring case.
pub(crate) async fn save_layer(tx: &mut Tx, a: &Actor, key: Uuid, input: &Value) -> Result<Value> {
    checked(tx, a, input).await?;
    let label = label(input)?;
    let current = existing(tx, a).await?;
    if current
        .iter()
        .any(|layer| layer["id"] != key.to_string() && same_label(layer, &label))
    {
        return Err(Error::new(409, "INVENTORY_LAYER_NAME_TAKEN"));
    }
    // The name, and the former one on a rename.
    let mut details = json!({"name":label});
    if let Some(layer) = current.iter().find(|layer| layer["id"] == key.to_string()) {
        if layer["label"] != json!(label) {
            details["nameBefore"] = layer["label"].clone();
        }
        db::execute(
            tx,
            "UPDATE inventory_layers \
             SET label=$3,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(key), text(label)],
        )
        .await?;
    } else {
        details["creation"] = json!(true);
        insert(tx, a, key, &label, current.len()).await?;
    }
    changed_with(tx, a, "inventory.layer.saved", key, details).await
}

/// Its types stay in the metamodel, without a layer.
pub(crate) async fn delete_layer(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    input: &Value,
) -> Result<Value> {
    checked(tx, a, input).await?;
    let removed = db::execute(
        tx,
        "DELETE FROM inventory_layers WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    if removed == 0 {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    renumber(tx, a).await?;
    changed(tx, a, "inventory.layer.deleted", key).await
}

async fn renumber(tx: &mut Tx, a: &Actor) -> Result<()> {
    db::execute(
        tx,
        "UPDATE inventory_layers l \
         SET position=o.rank \
         FROM (SELECT id,(row_number() OVER (ORDER BY position,id))-1 AS rank \
         FROM inventory_layers WHERE org_id=$1) o \
         WHERE l.org_id=$1 AND l.id=o.id AND l.position<>o.rank",
        &[id(a.org)],
    )
    .await?;
    Ok(())
}

/// `ids` lists every layer exactly once, in the new order.
pub(crate) async fn order_layers(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    checked(tx, a, input).await?;
    let ids = input["ids"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(uuid)
        .collect::<Result<Vec<_>>>()?;
    let current = existing(tx, a)
        .await?
        .iter()
        .map(|layer| uuid(&layer["id"]))
        .collect::<Result<HashSet<_>>>()?;
    if ids.len() != current.len() || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(Error::invalid());
    }
    if ids.iter().any(|key| !current.contains(key)) {
        return Err(Error::invalid());
    }
    db::execute(
        tx,
        "UPDATE inventory_layers l \
         SET position=o.rank-1,updated_at=clock_timestamp() \
         FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id,rank) \
         WHERE l.org_id=$1 AND l.id=o.id",
        &[id(a.org), Param::Ids(ids)],
    )
    .await?;
    changed(tx, a, "inventory.layers.ordered", a.org).await
}

/// Puts the type `inventory` in a layer, or in none. Restricted types follow their own access rule.
pub(crate) async fn assign_layer(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    input: &Value,
) -> Result<Value> {
    checked(tx, a, input).await?;
    writable(tx, a, inventory).await?;
    let layer = match &input["layerId"] {
        Value::Null => None,
        value => Some(uuid(value)?),
    };
    if let Some(layer) = layer
        && !existing(tx, a)
            .await?
            .iter()
            .any(|current| current["id"] == layer.to_string())
    {
        return Err(Error::new(400, "INVENTORY_LAYER_INVALID"));
    }
    db::execute(
        tx,
        "UPDATE inventory_definitions SET layer_id=$3 WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(inventory), Param::Id(layer)],
    )
    .await?;
    changed(tx, a, "inventory.layer.assigned", inventory).await
}

/// Copies layers from the enterprise model or a portable file. A layer whose id or label
/// already exists is reused; others are added at the end. Only `types` are assigned: the
/// types brought by the same installation or import, never types already in place.
pub(crate) async fn merge_layers(
    tx: &mut Tx,
    a: &Actor,
    incoming: &[Value],
    types: &HashSet<Uuid>,
) -> Result<()> {
    a.require("metamodel.manage")?;
    if incoming.is_empty() {
        return Ok(());
    }
    let mut current = existing(tx, a).await?;
    for layer in incoming {
        let label = label(layer)?;
        let wanted = layer["id"].as_str().and_then(|v| Uuid::parse_str(v).ok());
        let found = current
            .iter()
            .find(|c| wanted.is_some_and(|w| c["id"] == w.to_string()))
            .or_else(|| current.iter().find(|c| same_label(c, &label)))
            .map(|c| uuid(&c["id"]))
            .transpose()?;
        let key = match found {
            Some(key) => key,
            None => {
                let key = wanted.unwrap_or_else(Uuid::new_v4);
                insert(tx, a, key, &label, current.len()).await?;
                current.push(json!({"id":key,"label":label}));
                key
            }
        };
        let assigned = layer["typeIds"]
            .as_array()
            .ok_or_else(Error::invalid)?
            .iter()
            .map(uuid)
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .filter(|t| types.contains(t))
            .collect::<Vec<_>>();
        db::execute(
            tx,
            "UPDATE inventory_definitions SET layer_id=$2 WHERE org_id=$1 AND id=ANY($3)",
            &[id(a.org), id(key), Param::Ids(assigned)],
        )
        .await?;
    }
    db::execute(
        tx,
        "UPDATE organizations \
         SET inventory_layers_version=inventory_layers_version+1 \
         WHERE id=$1",
        &[id(a.org)],
    )
    .await?;
    Ok(())
}

/// Layers of a portable file (optional), assigned to the file's types.
pub(crate) async fn import_layers(tx: &mut Tx, a: &Actor, file: &Value) -> Result<()> {
    let Some(incoming) = file["layers"].as_array() else {
        return Ok(());
    };
    let types = file["inventories"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(|d| uuid(&d["id"]))
        .collect::<Result<HashSet<_>>>()?;
    merge_layers(tx, a, incoming, &types).await
}
