//! Inventory objects as targets of diagram element links.
//! Labels follow the object title: its `title` attribute, or else its first attribute.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::{
        authorization::public::{Actor, uuid},
        organization::public as org,
    },
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::HashMap;
const TARGET: &str = "SELECT o.id AS \"targetId\",'inventory'::text AS \"targetType\",\
                      left(coalesce(nullif(scalengi_translated(o.translations,coalesce((SELECT attr->>'key' \
                      FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
                      LIMIT 1),d.attributes->0->>'key'),\
                      o.values->>coalesce((SELECT attr->>'key' \
                      FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
                      LIMIT 1),d.attributes->0->>'key')),''),o.id::text),120) AS label,\
                      d.id AS \"inventoryId\",left(d.name,120) AS \"inventoryName\" \
                      FROM inventory_objects o \
                      JOIN inventory_definitions d ON d.org_id=o.org_id AND d.id=o.inventory_id \
                      WHERE o.org_id=$1";
/// Whether the actor may see inventory objects at all: module enabled and `inventory.read`.
async fn readable(tx: &mut Tx, a: &Actor) -> Result<bool> {
    Ok(a.can("inventory.read") && org::modules(tx, a).await?["inventory"] == true)
}
/// Current label of each readable object, keyed `inventory:<id>`; none without `inventory.read`
/// or when the inventory module is disabled.
pub(crate) async fn resolve_link_targets(
    tx: &mut Tx,
    a: &Actor,
    ids: Vec<uuid::Uuid>,
) -> Result<HashMap<String, Value>> {
    if ids.is_empty() || !readable(tx, a).await? {
        return Ok(HashMap::new());
    }
    let mut result = HashMap::new();
    let query = db::Statement::new(TARGET).push(" AND o.id=ANY($2::uuid[])");
    for row in db::rows(tx, query, &[id(a.org), Param::Ids(ids)]).await? {
        result.insert(format!("inventory:{}", string(&row, "targetId")?), row);
    }
    Ok(result)
}
/// Objects whose title or inventory name contains the search, by inventory then title.
/// `allowed` holds the inventories a catalogue lets through, `None` for all.
pub(crate) async fn search_link_targets(
    tx: &mut Tx,
    a: &Actor,
    q: &Value,
    allowed: Option<&[(uuid::Uuid, Option<uuid::Uuid>)]>,
) -> Result<Value> {
    if !readable(tx, a).await? {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    // $3: an empty list means every inventory; otherwise the one chosen inventory.
    let chosen = match q["scopeId"].as_str() {
        Some(_) => vec![uuid(&q["scopeId"])?],
        None => Vec::new(),
    };
    let mut params = vec![id(a.org), text(string(q, "search")?), Param::Ids(chosen)];
    let scope = super::scopes::condition(tx, a, allowed, &mut params).await?;
    // Found by its name in any language offered, listed under the one the caller reads.
    let filtered = db::Statement::new("SELECT t.* FROM (")
        .push(TARGET)
        .append(&scope)
        .push(
            ") t JOIN inventory_objects n ON n.org_id=$1 AND n.id=t.\"targetId\" \
             JOIN inventory_definitions d ON d.org_id=n.org_id AND d.id=n.inventory_id \
             WHERE (strpos(lower(t.label),lower($2))>0 \
             OR EXISTS(SELECT 1 FROM (SELECT coalesce((SELECT attr->>'key' \
             FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
             LIMIT 1),d.attributes->0->>'key') AS key) k \
             WHERE n.translations<>'{}'::jsonb \
             AND strpos(lower(coalesce(n.values->>k.key,'')||E'\\n'\
             ||scalengi_translations_text(n.translations,ARRAY[k.key])),lower($2))>0) \
             OR strpos(lower(t.\"inventoryName\"),lower($2))>0) \
             AND (cardinality($3::uuid[])=0 OR t.\"inventoryId\"=ANY($3::uuid[]))",
        );
    let count = db::one(
        tx,
        db::Statement::new("SELECT count(*)::int AS total FROM (")
            .append(&filtered)
            .push(") f"),
        &params,
    )
    .await?;
    params.push(Param::Int(limit));
    params.push(Param::Int((page - 1) * limit));
    let targets = db::rows(
        tx,
        filtered
            .push(" ORDER BY lower(t.\"inventoryName\"),lower(t.label),t.\"targetId\" LIMIT $")
            .number(params.len() - 1)
            .push(" OFFSET $")
            .number(params.len()),
        &params,
    )
    .await?;
    Ok(json!({"targets":targets,"total":count["total"],"page":page,"limit":limit}))
}
/// Whether the object still exists, for restores that drop links to deleted objects.
pub(crate) async fn existing_objects(
    tx: &mut Tx,
    a: &Actor,
    ids: Vec<uuid::Uuid>,
) -> Result<Vec<String>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    db::rows(
        tx,
        "SELECT id FROM inventory_objects WHERE org_id=$1 AND id=ANY($2::uuid[])",
        &[id(a.org), Param::Ids(ids)],
    )
    .await?
    .iter()
    .map(|r| Ok(string(r, "id")?.to_owned()))
    .collect()
}
/// Inventories holding at least one object, with that count; none without `inventory.read`
/// or when the inventory module is disabled.
/// `allowed` keeps only the objects a catalogue lets through.
pub(crate) async fn link_scopes(
    tx: &mut Tx,
    a: &Actor,
    allowed: Option<&[(uuid::Uuid, Option<uuid::Uuid>)]>,
) -> Result<Value> {
    if !readable(tx, a).await? {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let mut params = vec![id(a.org)];
    let scope = super::scopes::condition(tx, a, allowed, &mut params).await?;
    let scopes = db::rows(
        tx,
        db::Statement::new(
            "SELECT d.id,left(d.name,200) AS name,count(*)::int AS count \
             FROM inventory_definitions d \
             JOIN inventory_objects o ON o.org_id=d.org_id AND o.inventory_id=d.id \
             WHERE d.org_id=$1",
        )
        .append(&scope)
        .push(" GROUP BY d.id,d.name ORDER BY lower(d.name),d.id LIMIT 500"),
        &params,
    )
    .await?;
    Ok(json!({ "scopes": scopes }))
}
