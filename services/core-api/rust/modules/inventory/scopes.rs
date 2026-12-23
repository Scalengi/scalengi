//! Objects a catalogue scope lets through: a whole inventory, or the ones a shared list
//! view keeps (ADR 0051). Used by the link picker, the link checks and the catalogue lists.
use super::list_query;
use crate::{
    error::Result,
    infrastructure::database::{self as db, Param, Statement, Tx, id},
    modules::authorization::public::{Actor, uuid},
};
use std::collections::HashSet;
use uuid::Uuid;

/// ` AND (…)` on the object row `o`, or nothing when every inventory is allowed (`None`).
/// A scope whose view was deleted, is no longer shared or no longer fits the inventory
/// lets nothing through: a broken scope never opens more than it did.
pub(super) async fn condition(
    tx: &mut Tx,
    a: &Actor,
    scopes: Option<&[(Uuid, Option<Uuid>)]>,
    params: &mut Vec<Param>,
) -> Result<Statement> {
    let Some(scopes) = scopes else {
        return Ok(Statement::new(""));
    };
    let whole = scopes
        .iter()
        .filter(|(_, view)| view.is_none())
        .map(|(inventory, _)| *inventory)
        .collect();
    params.push(Param::Ids(whole));
    let mut sql = Statement::new(" AND (o.inventory_id=ANY($")
        .number(params.len())
        .push("::uuid[])");
    let views = scopes
        .iter()
        .filter_map(|(_, view)| *view)
        .collect::<Vec<_>>();
    if views.is_empty() {
        return Ok(sql.push(")"));
    }
    let rows = db::rows(
        tx,
        "SELECT v.id,v.inventory_id AS \"inventoryId\",v.settings \
         FROM inventory_list_views v \
         WHERE v.org_id=$1 AND v.id=ANY($2::uuid[]) AND v.visibility='organization'",
        &[id(a.org), Param::Ids(views)],
    )
    .await?;
    for row in rows {
        let inventory = uuid(&row["inventoryId"])?;
        if !scopes.contains(&(inventory, Some(uuid(&row["id"])?))) {
            continue;
        }
        let kept = params.len();
        params.push(id(inventory));
        let definition = super::public::definition(tx, a, inventory).await?;
        match list_query::filters(&definition, &row["settings"], params) {
            Ok(filters) => {
                sql = sql
                    .push(" OR (o.inventory_id=$")
                    .number(kept + 1)
                    .append(&filters)
                    .push(")");
            }
            // The attribute a filter names was removed or changed type.
            Err(_) => params.truncate(kept),
        }
    }
    Ok(sql.push(")"))
}

/// The objects among `ids` that the scopes let through.
pub(crate) async fn in_scope(
    tx: &mut Tx,
    a: &Actor,
    ids: Vec<Uuid>,
    scopes: &[(Uuid, Option<Uuid>)],
) -> Result<HashSet<Uuid>> {
    if ids.is_empty() {
        return Ok(HashSet::new());
    }
    let mut params = vec![id(a.org), Param::Ids(ids)];
    let condition = condition(tx, a, Some(scopes), &mut params).await?;
    db::rows(
        tx,
        Statement::new(
            "SELECT o.id FROM inventory_objects o WHERE o.org_id=$1 AND o.id=ANY($2::uuid[])",
        )
        .append(&condition),
        &params,
    )
    .await?
    .iter()
    .map(|row| uuid(&row["id"]))
    .collect()
}

/// Whether a catalogue scope relies on this view: it then stays shared and stays there.
pub(super) async fn used(tx: &mut Tx, a: &Actor, view: Uuid) -> Result<bool> {
    Ok(db::one(
        tx,
        "SELECT EXISTS(SELECT 1 FROM catalog_inventory_scopes \
         WHERE org_id=$1 AND list_view_id=$2) AS used",
        &[id(a.org), id(view)],
    )
    .await?["used"]
        == true)
}
