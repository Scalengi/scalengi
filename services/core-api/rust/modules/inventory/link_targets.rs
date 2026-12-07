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
                      left(coalesce(nullif(o.values->>coalesce((SELECT attr->>'key' \
                      FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
                      LIMIT 1),d.attributes->0->>'key'),''),o.id::text),120) AS label,\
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
/// `allowed` holds the inventories of the diagram's catalogue, `None` for all.
pub(crate) async fn search_link_targets(
    tx: &mut Tx,
    a: &Actor,
    q: &Value,
    allowed: Option<&[uuid::Uuid]>,
) -> Result<Value> {
    if !readable(tx, a).await? {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    let search = string(q, "search")?;
    let chosen = match q["scopeId"].as_str() {
        Some(_) => vec![uuid(&q["scopeId"])?],
        None => allowed.map(<[_]>::to_vec).unwrap_or_default(),
    };
    let outside = match allowed {
        Some(list) => chosen.is_empty() || chosen.iter().any(|i| !list.contains(i)),
        None => false,
    };
    if outside {
        return Ok(json!({"targets":[],"total":0,"page":page,"limit":limit}));
    }
    let scope = Param::Ids(chosen);
    // $3: an empty list means every inventory; otherwise the one chosen inventory.
    let filtered = db::Statement::new("SELECT * FROM (").push(TARGET).push(
        ") t WHERE (strpos(lower(t.label),lower($2))>0 \
         OR strpos(lower(t.\"inventoryName\"),lower($2))>0) \
         AND (cardinality($3::uuid[])=0 OR t.\"inventoryId\"=ANY($3::uuid[]))",
    );
    let count = db::one(
        tx,
        db::Statement::new("SELECT count(*)::int AS total FROM (")
            .append(&filtered)
            .push(") f"),
        &[id(a.org), text(search), scope.clone()],
    )
    .await?;
    let targets = db::rows(
        tx,
        filtered.push(
            " ORDER BY lower(t.\"inventoryName\"),lower(t.label),t.\"targetId\" LIMIT $4 OFFSET $5",
        ),
        &[
            id(a.org),
            text(search),
            scope,
            Param::Int(limit),
            Param::Int((page - 1) * limit),
        ],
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
/// `allowed` keeps only the inventories of the diagram's catalogue.
pub(crate) async fn link_scopes(
    tx: &mut Tx,
    a: &Actor,
    allowed: Option<&[uuid::Uuid]>,
) -> Result<Value> {
    if !readable(tx, a).await? {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let mut scopes = db::rows(
        tx,
        "SELECT d.id,left(d.name,200) AS name,count(*)::int AS count \
         FROM inventory_definitions d \
         JOIN inventory_objects o ON o.org_id=d.org_id AND o.inventory_id=d.id \
         WHERE d.org_id=$1 \
         GROUP BY d.id,d.name \
         ORDER BY lower(d.name),d.id \
         LIMIT 500",
        &[id(a.org)],
    )
    .await?;
    if let Some(list) = allowed {
        scopes.retain(|row| uuid(&row["id"]).is_ok_and(|i| list.contains(&i)));
    }
    Ok(json!({ "scopes": scopes }))
}
