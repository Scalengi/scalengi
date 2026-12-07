//! Public, batch-filtered process targets; links never confer access.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::authorization::public::{Actor, uuid},
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;
/// Inventories the diagram's catalogue lets its links use and show; `None`
/// keeps every inventory. The caller has already checked access to the diagram.
pub(crate) async fn inventory_scope(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
) -> Result<Option<Vec<Uuid>>> {
    let row = db::one(
        tx,
        "SELECT c.inventory_ids AS ids \
         FROM processes p \
         JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id \
         WHERE p.org_id=$1 AND p.id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    row["ids"]
        .as_array()
        .map(|ids| ids.iter().map(uuid).collect::<Result<Vec<_>>>())
        .transpose()
}
pub(crate) async fn resolve_link_targets(
    tx: &mut Tx,
    a: &Actor,
    links: &[Value],
) -> Result<HashMap<String, Value>> {
    let mut processes = Vec::new();
    for link in links {
        let target = uuid(&link["targetId"])?;
        match string(link, "targetType")? {
            "process" => processes.push(target),
            // Inventory objects are resolved by the inventory module.
            "inventory" => {}
            // A catalog is not a link target.
            _ => return Err(Error::invalid()),
        }
    }
    let mut result = HashMap::new();
    if processes.is_empty() {
        return Ok(result);
    }
    for row in db::rows(
        tx,
        "SELECT id AS \"targetId\",'process'::text AS \"targetType\",\
         scalengi_reader_text(org_id,id,$3,'name',name) AS label,\
         catalog_id AS \"catalogId\" \
         FROM processes \
         WHERE org_id=$1 AND id=ANY($2::uuid[]) \
         AND scalengi_can_read_process(org_id,id,$3)",
        &[id(a.org), Param::Ids(processes), id(a.user)],
    )
    .await?
    {
        result.insert(format!("process:{}", string(&row, "targetId")?), row);
    }
    Ok(result)
}
/// Diagrams an element can link to; inventory objects are searched by the inventory module.
pub(crate) async fn search_link_targets(tx: &mut Tx, a: &Actor, q: &Value) -> Result<Value> {
    if string(q, "targetType")? != "process" {
        return Err(Error::invalid());
    }
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    let scope = match q["scopeId"].as_str() {
        Some(_) => Param::Ids(vec![uuid(&q["scopeId"])?]),
        None => Param::Ids(Vec::new()),
    };
    let params = [
        id(a.org),
        id(a.user),
        text(string(q, "search")?),
        scope,
        Param::Int(limit),
        Param::Int((page - 1) * limit),
    ];
    // $4: an empty list means every catalog; otherwise the one chosen catalog.
    // The name searched and listed is the one the caller reads.
    const CONDITION: &str = " \
                             FROM processes \
                             WHERE org_id=$1 AND scalengi_can_read_process(org_id,id,$2) \
                             AND strpos(lower(scalengi_reader_text(org_id,id,$2,'name',name)),lower($3))>0 \
                             AND (cardinality($4::uuid[])=0 OR catalog_id=ANY($4::uuid[]))";
    let count = db::one(
        tx,
        db::Statement::new("SELECT count(*)::int AS total").push(CONDITION),
        &params[..4],
    )
    .await?;
    let targets = db::rows(
        tx,
        db::Statement::new(
            "SELECT id AS \"targetId\",'process'::text AS \"targetType\",\
             scalengi_reader_text(org_id,id,$2,'name',name) AS label,\
             catalog_id AS \"catalogId\"",
        )
        .push(CONDITION)
        .push(" ORDER BY label,id LIMIT $5 OFFSET $6"),
        &params,
    )
    .await?;
    Ok(json!({"targets":targets,"total":count["total"],"page":page,"limit":limit}))
}
pub(crate) async fn restore_category_available(
    tx: &mut Tx,
    a: &Actor,
    catalog: uuid::Uuid,
    category: &Value,
) -> Result<bool> {
    if category.is_null() {
        return Ok(true);
    }
    Ok(!db::rows(
        tx,
        "SELECT id FROM categories WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
        &[id(a.org), id(catalog), id(uuid(category)?)],
    )
    .await?
    .is_empty())
}
/// Catalogs holding at least one diagram the actor can read, with that count. A catalog
/// whose diagrams are all hidden by access rights is not listed.
pub(crate) async fn link_scopes(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let scopes = db::rows(
        tx,
        "SELECT c.id,left(c.name,200) AS name,count(*)::int AS count \
         FROM catalogs c \
         JOIN processes p ON p.org_id=c.org_id AND p.catalog_id=c.id \
         WHERE c.org_id=$1 AND scalengi_can_read_process(p.org_id,p.id,$2) \
         GROUP BY c.id,c.name \
         ORDER BY lower(c.name),c.id \
         LIMIT 500",
        &[id(a.org), id(a.user)],
    )
    .await?;
    Ok(json!({ "scopes": scopes }))
}
