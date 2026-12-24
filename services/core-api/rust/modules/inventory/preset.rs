use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Tx},
    modules::{
        authorization::public::{self as auth, Actor},
        inventory::public as inventory,
    },
    protocol::Protocol,
};
use serde_json::{Value, json};

/// French is the source of the preset; the other languages are keyed by it.
fn localize(value: &mut Value, locale: &str) -> Result<()> {
    let source = match locale {
        "en" => include_str!("../../../../../config/metamodels/enterprise-v4.en.json"),
        "es" => include_str!("../../../../../config/metamodels/enterprise-v4.es.json"),
        "de" => include_str!("../../../../../config/metamodels/enterprise-v4.de.json"),
        _ => return Ok(()),
    };
    let texts: serde_json::Map<String, Value> = serde_json::from_str(source)?;
    fn walk(value: &mut Value, texts: &serde_json::Map<String, Value>) {
        match value {
            Value::Object(map) => {
                for (key, item) in map.iter_mut() {
                    if matches!(
                        key.as_str(),
                        "name" | "description" | "label" | "forwardLabel" | "reverseLabel"
                    ) && let Some(text) = item.as_str().and_then(|s| texts.get(s))
                    {
                        *item = text.clone();
                        continue;
                    }
                    walk(item, texts);
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|item| walk(item, texts)),
            _ => {}
        }
    }
    walk(value, &texts);
    Ok(())
}

pub(crate) async fn preset(tx: &mut Tx, actor: &Actor, protocol: &Protocol) -> Result<Value> {
    actor.require("metamodel.manage")?;
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../../../config/metamodels/enterprise-v4.json"
    ))?;
    // Default data follows the organization's language; ids and keys never change.
    let locale = db::one(
        tx,
        "SELECT default_locale FROM organizations WHERE id=$1",
        &[db::id(actor.org)],
    )
    .await?;
    localize(
        &mut value,
        locale["default_locale"].as_str().unwrap_or("en"),
    )?;
    let current = inventory::list(tx, actor).await?;
    let definitions = value["definitions"]
        .as_array()
        .ok_or_else(Error::internal)?;
    let existing = current["inventories"]
        .as_array()
        .ok_or_else(Error::internal)?;
    let present = definitions
        .iter()
        .filter(|d| existing.iter().any(|e| e["id"] == d["id"]))
        .count();
    let conflict = definitions.iter().any(|d| {
        existing.iter().any(|e| {
            e["name"].as_str().map(str::to_lowercase) == d["name"].as_str().map(str::to_lowercase)
        })
    });
    value["availability"] = json!(if present == definitions.len() {
        "installed"
    } else if present > 0 {
        "partial"
    } else if conflict {
        "conflict"
    } else {
        "available"
    });
    protocol
        .validate("metamodelPreset", &value)
        .map_err(|_| Error::internal())?;
    Ok(value)
}

/// Caller holds the exclusive organisation lock, or creates that organisation in this transaction.
pub(crate) async fn install_preset(
    tx: &mut Tx,
    actor: &Actor,
    protocol: &Protocol,
) -> Result<Value> {
    let value = preset(tx, actor, protocol).await?;
    match value["availability"].as_str() {
        Some("installed") => {
            // Already installed, by this request or an earlier one: nothing changes.
            auth::audit_unchanged(tx).await?;
            return inventory::list(tx, actor).await;
        }
        Some("available") => {}
        _ => return Err(Error::new(409, "METAMODEL_PRESET_CONFLICT")),
    }
    let clock = db::one(tx, "SELECT clock_timestamp() AS stamp", &[]).await?;
    let mut definitions = value["definitions"]
        .as_array()
        .ok_or_else(Error::internal)?
        .clone();
    for definition in &mut definitions {
        definition["createdAt"] = clock["stamp"].clone();
        definition["updatedAt"] = clock["stamp"].clone();
    }
    let input = protocol.input("inventoryImportInput", json!({"mode":"merge","repository":{
        "schemaVersion":2,"id":actor.org,"name":value["name"],"createdAt":clock["stamp"],"updatedAt":clock["stamp"],"inventories":definitions,"items":[],"relations":value["relations"]
    }}))?;
    inventory::import(tx, actor, &input).await?;
    // The model's layers become the organization's own, in its language.
    let types = definitions
        .iter()
        .map(|d| auth::uuid(&d["id"]))
        .collect::<Result<std::collections::HashSet<_>>>()?;
    let groups = value["groups"].as_array().ok_or_else(Error::internal)?;
    let layers = groups
        .iter()
        .map(|g| json!({"label":g["label"],"typeIds":g["typeIds"]}))
        .collect::<Vec<_>>();
    inventory::merge_layers(tx, actor, &layers, &types).await?;
    auth::audit(tx, actor, "inventory.metamodel.initialized", actor.org).await?;
    inventory::list(tx, actor).await
}
