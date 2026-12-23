//! Inventories a catalogue's diagrams may use, each one whole or narrowed to a shared
//! list view, and whether the catalogue's members may list it (ADR 0051).
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json},
    modules::authorization::public::{self as auth, Actor, uuid},
};
use serde_json::Value;
use uuid::Uuid;

/// An allowed inventory, and the list view that narrows it.
type Scope = (Uuid, Option<Uuid>);

fn scope(v: &Value) -> Result<Scope> {
    let view = &v["listViewId"];
    Ok((
        uuid(&v["inventoryId"])?,
        if view.is_null() {
            None
        } else {
            Some(uuid(view)?)
        },
    ))
}

/// Inventories the diagram's catalogue lets its links use and show; `None`
/// keeps every inventory. The caller has already checked access to the diagram.
pub(crate) async fn inventory_scope(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
) -> Result<Option<Vec<Scope>>> {
    let row = db::one(
        tx,
        "SELECT CASE WHEN c.inventory_ids IS NOT NULL THEN \
         coalesce((SELECT jsonb_agg(jsonb_build_object('inventoryId',i.id,\
         'listViewId',s.list_view_id)) \
         FROM unnest(c.inventory_ids) i(id) \
         LEFT JOIN catalog_inventory_scopes s ON s.org_id=c.org_id AND s.catalog_id=c.id \
         AND s.inventory_id=i.id),'[]'::jsonb) END AS scopes \
         FROM processes p \
         JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id \
         WHERE p.org_id=$1 AND p.id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    row["scopes"]
        .as_array()
        .map(|scopes| scopes.iter().map(scope).collect())
        .transpose()
}

/// The inventories the catalogue lists for its members: people who read the catalogue or
/// one of its categories. Someone who only received one diagram gets none.
pub(crate) async fn browsable_scopes(tx: &mut Tx, a: &Actor, catalog: Uuid) -> Result<Vec<Scope>> {
    super::public::access(tx, a, catalog, super::public::Level::View).await?;
    db::rows(
        tx,
        "SELECT s.inventory_id AS \"inventoryId\",s.list_view_id AS \"listViewId\" \
         FROM catalog_inventory_scopes s \
         JOIN catalogs c ON c.org_id=s.org_id AND c.id=s.catalog_id \
         WHERE s.org_id=$1 AND s.catalog_id=$2 AND s.browsable \
         AND s.inventory_id=ANY(c.inventory_ids) \
         AND (scalengi_can_read_catalog(s.org_id,s.catalog_id,$3) \
         OR EXISTS(SELECT 1 FROM categories k \
         WHERE k.org_id=s.org_id AND k.catalog_id=s.catalog_id \
         AND scalengi_category_right(k.org_id,k.id,$3) IS NOT NULL))",
        &[id(a.org), id(catalog), id(a.user)],
    )
    .await?
    .iter()
    .map(scope)
    .collect()
}

/// An inventory that becomes "links only" is no longer listed by any catalogue; an
/// administrator may open a scope of it again.
pub(crate) async fn close_browsing(tx: &mut Tx, a: &Actor, inventory: Uuid) -> Result<()> {
    db::execute(
        tx,
        "UPDATE catalog_inventory_scopes SET browsable=false \
         WHERE org_id=$1 AND inventory_id=$2 AND browsable",
        &[id(a.org), id(inventory)],
    )
    .await?;
    Ok(())
}

/// Saves the inventories of a catalogue. `inventoryScopes` states everything;
/// `inventoryIds`, the earlier field, only adds or removes inventories: those that stay
/// keep their scope. Without either, nothing changes.
pub(super) async fn save(tx: &mut Tx, a: &Actor, catalog: Uuid, v: &Value) -> Result<()> {
    if let Some(scopes) = v.get("inventoryScopes") {
        let ids = match scopes.as_array() {
            Some(list) => {
                let mut ids = list
                    .iter()
                    .map(|s| uuid(&s["inventoryId"]))
                    .collect::<Result<Vec<_>>>()?;
                ids.sort_unstable();
                ids.dedup();
                if ids.len() != list.len() {
                    return Err(Error::invalid());
                }
                check(tx, a, catalog, scopes).await?;
                Some(ids)
            }
            None => None,
        };
        allow(tx, a, catalog, ids).await?;
        db::execute(
            tx,
            "DELETE FROM catalog_inventory_scopes WHERE org_id=$1 AND catalog_id=$2",
            &[id(a.org), id(catalog)],
        )
        .await?;
        if scopes.is_array() {
            db::execute(
                tx,
                "INSERT INTO catalog_inventory_scopes(org_id,catalog_id,inventory_id,\
                 list_view_id,browsable) \
                 SELECT $1,$2,s.\"inventoryId\",s.\"listViewId\",coalesce(s.browsable,false) \
                 FROM jsonb_to_recordset($3::jsonb) \
                 s(\"inventoryId\" uuid,\"listViewId\" uuid,browsable boolean) \
                 WHERE s.\"listViewId\" IS NOT NULL OR coalesce(s.browsable,false)",
                &[id(a.org), id(catalog), json(scopes)],
            )
            .await?;
        }
    } else if let Some(inventories) = v.get("inventoryIds") {
        let ids = match auth::ids(inventories) {
            _ if inventories.is_null() => None,
            Ok(Param::Ids(ids)) => Some(ids),
            Ok(_) => return Err(Error::internal()),
            Err(error) => return Err(error),
        };
        allow(tx, a, catalog, ids).await?;
        db::execute(
            tx,
            "DELETE FROM catalog_inventory_scopes s \
             USING catalogs c \
             WHERE s.org_id=$1 AND s.catalog_id=$2 AND c.org_id=s.org_id AND c.id=s.catalog_id \
             AND (c.inventory_ids IS NULL OR NOT s.inventory_id=ANY(c.inventory_ids))",
            &[id(a.org), id(catalog)],
        )
        .await?;
    }
    Ok(())
}

async fn allow(tx: &mut Tx, a: &Actor, catalog: Uuid, ids: Option<Vec<Uuid>>) -> Result<()> {
    db::execute(
        tx,
        "UPDATE catalogs \
         SET inventory_ids=CASE WHEN $3 THEN ARRAY(SELECT DISTINCT unnest($4::uuid[]) \
         ORDER BY 1) END \
         WHERE org_id=$1 AND id=$2",
        &[
            id(a.org),
            id(catalog),
            Param::Bool(ids.is_some()),
            Param::Ids(ids.unwrap_or_default()),
        ],
    )
    .await?;
    Ok(())
}

/// A scope names a view shared with the organization, of that same inventory. Listing a
/// "links only" inventory in a catalogue opens what only administrators open: they decide.
async fn check(tx: &mut Tx, a: &Actor, catalog: Uuid, scopes: &Value) -> Result<()> {
    let row = db::one(
        tx,
        "SELECT coalesce(bool_or((s.\"listViewId\" IS NOT NULL AND v.id IS NULL) \
         OR (coalesce(s.browsable,false) AND d.id IS NULL)),false) AS unavailable,\
         coalesce(bool_or(coalesce(s.browsable,false) AND d.links_only \
         AND NOT (coalesce(c.browsable,false) \
         AND c.list_view_id IS NOT DISTINCT FROM s.\"listViewId\")),false) AS closed \
         FROM jsonb_to_recordset($3::jsonb) \
         s(\"inventoryId\" uuid,\"listViewId\" uuid,browsable boolean) \
         LEFT JOIN inventory_definitions d ON d.org_id=$1 AND d.id=s.\"inventoryId\" \
         LEFT JOIN inventory_list_views v ON v.org_id=$1 AND v.id=s.\"listViewId\" \
         AND v.inventory_id=s.\"inventoryId\" AND v.visibility='organization' \
         LEFT JOIN catalog_inventory_scopes c ON c.org_id=$1 AND c.catalog_id=$2 \
         AND c.inventory_id=s.\"inventoryId\"",
        &[id(a.org), id(catalog), json(scopes)],
    )
    .await?;
    if row["unavailable"] == true {
        return Err(Error::new(409, "INVENTORY_SCOPE_UNAVAILABLE"));
    }
    if row["closed"] == true && a.admin().is_err() {
        return Err(Error::new(403, "ADMIN_ROLE_REQUIRED"));
    }
    Ok(())
}
