//! Access per inventory: open to every `inventory.read` member until restricted,
//! then shared with members or business roles, read-only or with editing. Row-level
//! security filters every read; these commands manage the grants. In "links only" mode the
//! inventory stays readable where it is linked, and only administrators open its list.
use super::public::{definition, writable};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, optional_id, text},
    modules::{
        authorization::public::{self as auth, Actor},
        organization::public as org,
    },
    protocol::string,
};
use serde_json::{Value, json};
use uuid::Uuid;

/// Who can see the inventory and who may change that; the directory feeds the picker.
pub(crate) async fn access(tx: &mut Tx, a: &Actor, inventory: Uuid) -> Result<Value> {
    let d = definition(tx, a, inventory).await?;
    let manageable = a.can("inventory.configure")
        && (d["restricted"] != true || matches!(d["access"].as_str(), Some("admin" | "edit")));
    let rows = db::rows(
        tx,
        "SELECT id,user_id AS \"userId\",role_id AS \"roleId\",permission \
         FROM inventory_permissions \
         WHERE org_id=$1 AND inventory_id=$2 \
         ORDER BY id \
         LIMIT 1500",
        &[id(a.org), id(inventory)],
    )
    .await?;
    let ids = |key: &str| -> Vec<Uuid> {
        rows.iter()
            .filter_map(|row| row[key].as_str().and_then(|s| Uuid::parse_str(s).ok()))
            .collect()
    };
    let names = org::labels(tx, a, ids("userId"), ids("roleId")).await?;
    let permissions: Vec<Value> = rows
        .iter()
        .map(|row| {
            let subject = row["userId"]
                .as_str()
                .or(row["roleId"].as_str())
                .unwrap_or("");
            let mut item = row.clone();
            item["label"] = names.get(subject).cloned().unwrap_or_else(|| json!(""));
            item
        })
        .collect();
    let directory = if manageable {
        org::directory(tx, a).await?
    } else {
        json!({"members":[],"roles":[]})
    };
    Ok(json!({
        "restricted": d["restricted"] == true,
        "linksOnly": d["linksOnly"] == true,
        "administrator": d["access"] == "admin",
        "manageable": manageable,
        "permissions": permissions,
        "directory": directory,
    }))
}

/// Opens or restricts the inventory. Someone who is not an owner or an admin may restrict it
/// only after sharing it with themselves for editing: no one locks themselves out.
pub(crate) async fn save_access(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    v: &Value,
) -> Result<Value> {
    a.require("inventory.configure")?;
    let d = writable(tx, a, inventory).await?;
    let restricted = v["restricted"].as_bool().ok_or_else(Error::invalid)?;
    // Absent, the browse mode stays as it is; a restricted inventory is never "links only".
    let links_only = v["linksOnly"]
        .as_bool()
        .unwrap_or(!restricted && d["linksOnly"] == true);
    if restricted && links_only {
        return Err(Error::invalid());
    }
    // Entering or leaving "links only" decides who opens the whole list: administrators.
    if (d["linksOnly"] == true) != links_only && d["access"] != "admin" {
        return Err(Error::new(403, "ADMIN_ROLE_REQUIRED"));
    }
    if restricted && !own_edit(tx, a, &d, inventory).await? {
        return Err(Error::new(409, "INVENTORY_ACCESS_LOCKOUT"));
    }
    db::execute(
        tx,
        "UPDATE inventory_definitions SET restricted=$3,links_only=$4 WHERE org_id=$1 AND id=$2",
        &[
            id(a.org),
            id(inventory),
            Param::Bool(restricted),
            Param::Bool(links_only),
        ],
    )
    .await?;
    // Restricted or open, and what it was; the "links only" mode when it changed.
    let mut details = json!({"before":d["restricted"] == true,"after":restricted});
    auth::audit_field_changes(
        &mut details,
        &["linksOnly"],
        &d,
        &json!({ "linksOnly": links_only }),
    );
    auth::audit_detail(tx, a, "inventory.access.saved", inventory, None, details).await?;
    access(tx, a, inventory).await
}

/// Adds or changes one grant, or removes it (`target`). Removing one's own editing grant on
/// a restricted inventory is refused for the same reason as above.
pub(crate) async fn grant(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    target: Option<Uuid>,
    v: Option<&Value>,
) -> Result<Value> {
    a.require("inventory.configure")?;
    let d = writable(tx, a, inventory).await?;
    if let Some(v) = v {
        let conflict = if !v["userId"].is_null() {
            "(org_id,inventory_id,user_id) WHERE user_id IS NOT NULL"
        } else {
            "(org_id,inventory_id,role_id) WHERE role_id IS NOT NULL"
        };
        db::execute(
            tx,
            db::Statement::new(
                "INSERT INTO inventory_permissions(org_id,inventory_id,id,user_id,role_id,\
                 permission) \
                 VALUES($1,$2,$3,$4,$5,$6) \
                 ON CONFLICT ",
            )
            .push(conflict)
            .push(" DO UPDATE SET permission=excluded.permission"),
            &[
                id(a.org),
                id(inventory),
                id(Uuid::new_v4()),
                optional_id(&v["userId"])?,
                optional_id(&v["roleId"])?,
                text(string(v, "permission")?),
            ],
        )
        .await?;
        let subject = if v["userId"].is_null() {
            &v["roleId"]
        } else {
            &v["userId"]
        };
        let subject = auth::audit_name(tx, a, subject).await?;
        auth::audit_detail(
            tx,
            a,
            "inventory.permission.saved",
            inventory,
            None,
            json!({"subject":subject,"level":v["permission"]}),
        )
        .await?;
    } else {
        let dest = target.ok_or_else(Error::invalid)?;
        let gone = db::one(
            tx,
            "DELETE FROM inventory_permissions \
             WHERE org_id=$1 AND inventory_id=$2 AND id=$3 \
             RETURNING coalesce(user_id,role_id) AS subject,permission",
            &[id(a.org), id(inventory), id(dest)],
        )
        .await?;
        let subject = auth::audit_name(tx, a, &gone["subject"]).await?;
        auth::audit_detail(
            tx,
            a,
            "inventory.permission.removed",
            inventory,
            None,
            json!({"subject":subject,"level":gone["permission"]}),
        )
        .await?;
    }
    if d["restricted"] == true && !own_edit(tx, a, &d, inventory).await? {
        return Err(Error::new(409, "INVENTORY_ACCESS_LOCKOUT"));
    }
    Ok(json!({"ok":true}))
}

/// Whether the actor would still edit the inventory once restricted.
async fn own_edit(tx: &mut Tx, a: &Actor, d: &Value, inventory: Uuid) -> Result<bool> {
    if d["access"] == "admin" {
        return Ok(true);
    }
    let row = db::one(
        tx,
        "SELECT scalengi_inventory_grant($1,$2) AS access",
        &[id(a.org), id(inventory)],
    )
    .await?;
    Ok(row["access"] == "edit")
}
