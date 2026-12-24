//! Catalog policy is the public boundary consumed by documents/collaboration.
use crate::protocol::string;
use crate::{
    domain::translations,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, optional_id, text},
    modules::{
        authorization::public::{self as auth, Actor, Role, uuid},
        organization::public as organization,
    },
};
use serde_json::{Value, json};
use uuid::Uuid;
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(crate) enum Level {
    View,
    Create,
    Manage,
}
impl Level {
    pub(crate) fn parse(v: &str) -> Option<Self> {
        match v {
            "view" => Some(Self::View),
            "create_process" => Some(Self::Create),
            "manage" => Some(Self::Manage),
            _ => None,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::View => "view",
            Self::Create => "create_process",
            Self::Manage => "manage",
        }
    }
}
pub(crate) fn permission(a: &Actor, owner: Uuid, grants: &[Value]) -> Option<Level> {
    if !a.can("process.read") {
        return None;
    }
    let level = if a.role != Role::Member || a.user == owner {
        Some(Level::Manage)
    } else {
        grants
            .iter()
            .filter_map(|v| v.as_str().and_then(Level::parse))
            .max()
    };
    level.map(|level| ceiling(a, level))
}
/// The access role caps a catalog right (ADR 0032, D4): a grant never exceeds the role.
fn ceiling(a: &Actor, level: Level) -> Level {
    match level {
        Level::Manage if a.can("catalog.configure") => Level::Manage,
        Level::Manage | Level::Create if a.can("catalog.create_process") => Level::Create,
        _ => Level::View,
    }
}
const PROJECTION: &str = "c.id,c.version,c.name,c.description,c.icon,c.library_keys AS \"libraryKeys\",\
                          c.level_labels AS \"levelLabels\",c.children_title AS \"childrenTitle\",\
                          c.show_numbering AS \"showNumbering\",c.inventory_ids AS \"inventoryIds\",\
                          CASE WHEN c.inventory_ids IS NOT NULL THEN \
                          coalesce((SELECT jsonb_agg(jsonb_build_object('inventoryId',i.id,\
                          'listViewId',s.list_view_id,'browsable',coalesce(s.browsable,false)) \
                          ORDER BY i.id) FROM unnest(c.inventory_ids) i(id) \
                          LEFT JOIN catalog_inventory_scopes s ON s.org_id=c.org_id \
                          AND s.catalog_id=c.id AND s.inventory_id=i.id),'[]'::jsonb) \
                          END AS \"inventoryScopes\",\
                          c.owner_id AS \"ownerId\",\
                          (SELECT count(*)::int FROM processes p \
                          WHERE p.org_id=c.org_id AND p.catalog_id=c.id \
                          AND scalengi_can_read_process(p.org_id,p.id,$2)) AS \"processCount\",\
                          coalesce((SELECT array_agg(cp.permission) FROM catalog_permissions cp \
                          WHERE cp.org_id=c.org_id AND cp.catalog_id=c.id AND (cp.user_id=$2 \
                          OR cp.role_id=ANY($3::uuid[]))),'{}') AS grants,\
                          EXISTS(SELECT 1 FROM processes p \
                          WHERE p.org_id=c.org_id AND p.catalog_id=c.id \
                          AND scalengi_can_read_process(p.org_id,p.id,$2)) AS \"hasSharedProcess\",\
                          EXISTS(SELECT 1 FROM categories k \
                          WHERE k.org_id=c.org_id AND k.catalog_id=c.id \
                          AND scalengi_category_right(k.org_id,k.id,\
                          $2) IS NOT NULL) AS \"hasCategoryGrant\",\
                          coalesce((SELECT array_agg(k.id ORDER BY k.id) FROM categories k \
                          WHERE k.org_id=c.org_id AND k.catalog_id=c.id \
                          AND scalengi_category_right(k.org_id,k.id,$2) IN ('create','edit')),\
                          '{}') AS \"editCategoryIds\",\
                          (SELECT max(scalengi_category_right(k.org_id,k.id,$2)) FROM categories k \
                          WHERE k.org_id=c.org_id AND k.catalog_id=c.id \
                          AND scalengi_category_right(k.org_id,k.id,$2) IN ('create',\
                          'edit')) AS \"categoryLevel\"";
// A reader sees the published name and description.
const PROCESS: &str = "p.id,p.version,scalengi_reader_text(p.org_id,p.id,$3,'name',p.name) AS name,\
                       scalengi_reader_text(p.org_id,p.id,$3,'description',\
                       p.description) AS description,\
                       scalengi_reader_translations(p.org_id,p.id,$3,p.translations) AS translations,\
                       p.category_id AS \"categoryId\",\
                       p.catalog_id AS \"catalogId\",p.owner_id AS \"ownerId\",\
                       scalengi_shown_status(p.org_id,p.id,$3) AS status,\
                       to_char(p.updated_at AT TIME ZONE 'UTC',\
                       'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"updatedAt\",\
                       EXISTS(SELECT 1 FROM favorites f \
                       WHERE f.org_id=p.org_id AND f.process_id=p.id AND f.user_id=$3) AS favorite,\
                       p.parent_id AS \"parentId\",p.children_title AS \"childrenTitle\",p.position,\
                       EXISTS(SELECT 1 FROM modeling_documents d \
                       WHERE d.org_id=p.org_id AND d.id=p.id) AS \"hasDiagram\"";
/// The rows as the actor reads them: their language, and the reference beside it.
fn shown(a: &Actor, mut rows: Vec<Value>) -> Vec<Value> {
    for row in &mut rows {
        translations::present(a.content.as_ref(), row);
    }
    rows
}
fn project(a: &Actor, mut v: Value) -> Result<Option<Value>> {
    let grants = v["grants"].as_array().ok_or_else(Error::internal)?;
    // A shared diagram or a category right shows the catalogue, read only.
    let level = permission(a, uuid(&v["ownerId"])?, grants).or_else(|| {
        ((v["hasSharedProcess"] == true || v["hasCategoryGrant"] == true) && a.can("process.read"))
            .then_some(Level::View)
    });
    if let Some(level) = level {
        // Categories where a category right lets the person create entries, within the
        // access role ceiling (ADR 0032, D4); a catalogue right already covers them all.
        let creatable = if a.can("catalog.create_process") {
            v["editCategoryIds"].clone()
        } else {
            json!([])
        };
        let obj = v.as_object_mut().ok_or_else(Error::internal)?;
        obj.remove("grants");
        obj.remove("hasSharedProcess");
        obj.remove("hasCategoryGrant");
        obj.remove("editCategoryIds");
        // The highest category right, within the role, for the badge.
        let category_level = match obj.remove("categoryLevel").as_ref().and_then(Value::as_str) {
            Some("edit") if a.can("process.edit") && a.can("catalog.create_process") => {
                json!("edit")
            }
            Some(_) if a.can("catalog.create_process") => json!("create"),
            _ => Value::Null,
        };
        obj.insert("categoryLevel".into(), category_level);
        obj.insert("creatableCategoryIds".into(), creatable);
        obj.insert("permission".into(), json!(level.name()));
        Ok(Some(v))
    } else {
        Ok(None)
    }
}
pub(crate) async fn list(tx: &mut Tx, a: &Actor) -> Result<Vec<Value>> {
    let roles = organization::catalog_roles(tx, a).await?;
    db::rows(
        tx,
        db::Statement::new("")
            .push("SELECT ")
            .push(PROJECTION)
            .push(" FROM catalogs c WHERE c.org_id=$1 ORDER BY c.name LIMIT 1000"),
        &[id(a.org), id(a.user), Param::Ids(roles)],
    )
    .await?
    .into_iter()
    .map(|v| project(a, v))
    .collect::<Result<Vec<_>>>()
    .map(|v| v.into_iter().flatten().collect())
}
pub(crate) async fn page(tx: &mut Tx, a: &Actor, q: &Value) -> Result<Value> {
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    // Without process.read no catalogue is readable, and the
    // total says so instead of counting catalogues the rows then hide.
    if !a.can("process.read") {
        return Ok(json!({"catalogs":[],"total":0,"page":page,"limit":limit}));
    }
    let roles = organization::catalog_roles(tx, a).await?;
    let mut params = vec![
        id(a.org),
        id(a.user),
        Param::Ids(roles),
        Param::Bool(a.role != Role::Member),
        text(string(q, "search")?),
    ];
    // Apply access before COUNT/LIMIT: hidden catalogues must not affect totals or pages.
    let condition = "c.org_id=$1 AND ($4::boolean OR c.owner_id=$2 \
                     OR EXISTS(SELECT 1 FROM catalog_permissions cp \
                     WHERE cp.org_id=c.org_id AND cp.catalog_id=c.id AND (cp.user_id=$2 \
                     OR cp.role_id=ANY($3::uuid[]))) \
                     OR EXISTS(SELECT 1 FROM processes p \
                     WHERE p.org_id=c.org_id AND p.catalog_id=c.id \
                     AND scalengi_can_read_process(p.org_id,p.id,$2)) \
                     OR EXISTS(SELECT 1 FROM categories k \
                     WHERE k.org_id=c.org_id AND k.catalog_id=c.id \
                     AND scalengi_category_right(k.org_id,k.id,$2) IS NOT NULL)) AND ($5::text='' \
                     OR strpos(lower(c.name||' '||c.description),lower($5))>0)";
    let count = db::one(
        tx,
        db::Statement::new("")
            .push("SELECT count(*)::int AS total FROM catalogs c WHERE ")
            .push(condition),
        &params,
    )
    .await?;
    params.extend([Param::Int(limit), Param::Int((page - 1) * limit)]);
    let rows = db::rows(
        tx,
        db::Statement::new("")
            .push("SELECT ")
            .push(PROJECTION)
            .push(" FROM catalogs c WHERE ")
            .push(condition)
            .push(" ORDER BY c.name,c.id LIMIT $6 OFFSET $7"),
        &params,
    )
    .await?;
    let catalogs = rows
        .into_iter()
        .map(|v| project(a, v))
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    Ok(json!({"catalogs":catalogs,"total":count["total"],"page":page,"limit":limit}))
}
pub(crate) async fn access(
    tx: &mut Tx,
    a: &Actor,
    catalog: Uuid,
    required: Level,
) -> Result<Value> {
    let roles = organization::catalog_roles(tx, a).await?;
    let row = db::one(
        tx,
        db::Statement::new("")
            .push("SELECT ")
            .push(PROJECTION)
            .push(" FROM catalogs c WHERE c.org_id=$1 AND c.id=$4"),
        &[id(a.org), id(a.user), Param::Ids(roles), id(catalog)],
    )
    .await?;
    let row = project(a, row)?.ok_or(Error::new(403, "FORBIDDEN"))?;
    if row["permission"].as_str().and_then(Level::parse) < Some(required) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(row)
}
pub(crate) async fn detail(tx: &mut Tx, a: &Actor, c: Uuid) -> Result<Value> {
    let catalog = access(tx, a, c, Level::View).await?;
    let categories = db::rows(
        tx,
        "SELECT c.id,c.name,c.description,c.position,\
         (SELECT count(*)::int FROM processes p \
         WHERE p.org_id=c.org_id AND p.category_id=c.id \
         AND p.id IN (SELECT scalengi_readable_processes($1,$3))) AS \"processCount\" \
         FROM categories c \
         WHERE c.org_id=$1 AND c.catalog_id=$2 \
         AND (scalengi_can_read_catalog(c.org_id,c.catalog_id,$3) \
         OR scalengi_category_right(c.org_id,c.id,$3) IS NOT NULL \
         OR EXISTS(SELECT 1 FROM processes p \
         WHERE p.org_id=c.org_id AND p.category_id=c.id \
         AND p.id IN (SELECT scalengi_readable_processes($1,$3)))) \
         ORDER BY c.position,c.name,c.id \
         LIMIT 500",
        &[id(a.org), id(c), id(a.user)],
    )
    .await?;
    let processes = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push("SELECT ")
            .push(PROCESS)
            .push(
                " \
                 FROM processes p \
                 WHERE p.org_id=$1 AND p.catalog_id=$2 \
                 AND p.id IN (SELECT scalengi_readable_processes($1,$3)) \
                 ORDER BY p.updated_at DESC,p.id \
                 LIMIT 1000",
            ),
        &[id(a.org), id(c), id(a.user)],
    )
    .await?;
    let processes = shown(a, processes);
    let manager = catalog["permission"] == "manage";
    let mut grants = if manager {
        db::rows(
            tx,
            "SELECT id,user_id AS \"userId\",role_id AS \"roleId\",permission \
             FROM catalog_permissions \
             WHERE org_id=$1 AND catalog_id=$2",
            &[id(a.org), id(c)],
        )
        .await?
    } else {
        vec![]
    };
    // Rights given on one category, listed for the catalogue managers only.
    let mut category_grants = if manager {
        db::rows(
            tx,
            "SELECT cg.id,cg.category_id AS \"categoryId\",cg.user_id AS \"userId\",\
             cg.role_id AS \"roleId\",cg.permission \
             FROM category_permissions cg \
             JOIN categories k ON k.org_id=cg.org_id AND k.id=cg.category_id \
             WHERE cg.org_id=$1 AND k.catalog_id=$2",
            &[id(a.org), id(c)],
        )
        .await?
    } else {
        vec![]
    };
    let users = grants
        .iter()
        .chain(category_grants.iter())
        .filter(|v| !v["userId"].is_null())
        .map(|v| uuid(&v["userId"]))
        .collect::<Result<Vec<_>>>()?;
    let roles = grants
        .iter()
        .chain(category_grants.iter())
        .filter(|v| !v["roleId"].is_null())
        .map(|v| uuid(&v["roleId"]))
        .collect::<Result<Vec<_>>>()?;
    let labels = organization::labels(tx, a, users, roles).await?;
    for g in grants.iter_mut().chain(category_grants.iter_mut()) {
        let key = g["userId"].as_str().or(g["roleId"].as_str()).unwrap_or("");
        g["label"] = labels.get(key).cloned().unwrap_or(json!(""));
    }
    grants.sort_by(|a, b| a["label"].as_str().cmp(&b["label"].as_str()));
    category_grants.sort_by(|a, b| a["label"].as_str().cmp(&b["label"].as_str()));
    // Numbers on the whole hierarchy, for the entries the actor reads.
    let all = super::numbering::catalog_numbers(tx, a, c).await?;
    let numbers: serde_json::Map<String, Value> = processes
        .iter()
        .filter_map(|p| p["id"].as_str())
        .filter_map(|k| all.get(k).map(|n| (k.to_owned(), json!(n))))
        .collect();
    Ok(
        json!({"catalog":catalog,"categories":categories,"processes":processes,"numbers":numbers,"permissions":grants,"categoryPermissions":category_grants}),
    )
}
/// What a catalogue's event compares: short values, lists as names.
const CATALOG_STATE: &str = "SELECT name,description,icon,array_to_string(library_keys,', ') AS libraries,\
                             array_to_string(level_labels,' / ') AS levels,\
                             children_title AS \"childrenTitle\",show_numbering AS numbering,\
                             inventory_ids IS NULL AS \"allInventories\",\
                             coalesce((SELECT array_agg(d.name||CASE WHEN s.list_view_id IS NULL THEN '' \
                             ELSE ' › '||coalesce(v.name,'?') END ORDER BY d.name) \
                             FROM inventory_definitions d \
                             LEFT JOIN catalog_inventory_scopes s ON s.org_id=c.org_id \
                             AND s.catalog_id=c.id AND s.inventory_id=d.id \
                             LEFT JOIN inventory_list_views v ON v.org_id=s.org_id \
                             AND v.id=s.list_view_id \
                             WHERE d.org_id=c.org_id AND d.id=ANY(c.inventory_ids)),'{}') AS inventories,\
                             coalesce((SELECT array_agg(d.name ORDER BY d.name) \
                             FROM catalog_inventory_scopes s \
                             JOIN inventory_definitions d ON d.org_id=s.org_id AND d.id=s.inventory_id \
                             WHERE s.org_id=c.org_id AND s.catalog_id=c.id AND s.browsable),\
                             '{}') AS \"browsableInventories\" \
                             FROM catalogs c \
                             WHERE org_id=$1 AND id=$2";
fn names(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|list| {
            list.iter()
                .filter_map(|n| n.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}
pub(crate) async fn save(tx: &mut Tx, a: &Actor, target: Option<Uuid>, v: &Value) -> Result<Value> {
    let dest = target.unwrap_or_else(Uuid::new_v4);
    let before = if target.is_some() {
        access(tx, a, dest, Level::Manage).await?;
        Some(db::one(tx, CATALOG_STATE, &[id(a.org), id(dest)]).await?)
    } else {
        None
    };
    if target.is_some() {
        let changed = db::execute(
            tx,
            "UPDATE catalogs \
             SET name=$3,description=$4,icon=$5,library_keys=$6,level_labels=$8,\
             children_title=$9,show_numbering=$10,version=version+1 \
             WHERE org_id=$1 AND id=$2 AND version=$7",
            &[
                id(a.org),
                id(dest),
                text(string(v, "name")?),
                text(string(v, "description")?),
                text(string(v, "icon")?),
                texts(&v["libraryKeys"])?,
                Param::Int(v["version"].as_i64().ok_or_else(Error::invalid)?),
                texts(&v["levelLabels"])?,
                db::nullable(&v["childrenTitle"]),
                Param::Bool(v["showNumbering"].as_bool().unwrap_or(false)),
            ],
        )
        .await?;
        if changed != 1 {
            return Err(Error::new(409, "VERSION_CONFLICT"));
        }
    } else {
        a.require("catalog.create")?;
        auth::capacity(tx, a, "catalogs", 1000, None).await?;
        db::execute(
            tx,
            "INSERT INTO catalogs(org_id,id,owner_id,name,description,icon,library_keys,\
             level_labels,children_title,show_numbering) \
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
            &[
                id(a.org),
                id(dest),
                id(a.user),
                text(string(v, "name")?),
                text(string(v, "description")?),
                text(string(v, "icon")?),
                texts(&v["libraryKeys"])?,
                texts(&v["levelLabels"])?,
                db::nullable(&v["childrenTitle"]),
                Param::Bool(v["showNumbering"].as_bool().unwrap_or(false)),
            ],
        )
        .await?;
    }
    // Inventories this catalogue's diagrams may use, and their scope.
    super::inventory_scopes::save(tx, a, dest, v).await?;
    let mut details = json!({"name":v["name"]});
    if let Some(before) = &before {
        let after = db::one(tx, CATALOG_STATE, &[id(a.org), id(dest)]).await?;
        auth::audit_field_changes(
            &mut details,
            &[
                "name",
                "description",
                "icon",
                "libraries",
                "levels",
                "childrenTitle",
                "numbering",
                "allInventories",
            ],
            before,
            &after,
        );
        auth::audit_list_changes(
            &mut details,
            "inventories",
            &names(&before["inventories"]),
            &names(&after["inventories"]),
        );
        auth::audit_list_changes(
            &mut details,
            "browsableInventories",
            &names(&before["browsableInventories"]),
            &names(&after["browsableInventories"]),
        );
    }
    auth::audit_detail(
        tx,
        a,
        if target.is_some() {
            "catalog.updated"
        } else {
            "catalog.created"
        },
        dest,
        None,
        details,
    )
    .await?;
    Ok(json!({"id":dest}))
}
pub(crate) async fn delete(tx: &mut Tx, a: &Actor, c: Uuid) -> Result<Value> {
    access(tx, a, c, Level::Manage).await?;
    let gone = db::rows(
        tx,
        "DELETE FROM catalogs WHERE org_id=$1 AND id=$2 RETURNING name",
        &[id(a.org), id(c)],
    )
    .await?;
    let name = gone.first().and_then(|row| row["name"].as_str());
    auth::audit_detail(tx, a, "catalog.deleted", c, name, Value::Null).await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn category(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    target: Option<Uuid>,
    v: Option<&Value>,
) -> Result<Value> {
    access(tx, a, c, Level::Manage).await?;
    let dest = target.unwrap_or_else(Uuid::new_v4);
    if let Some(v) = v {
        if target.is_some() {
            db::one(
                tx,
                "UPDATE categories \
                 SET name=$4,description=$5 \
                 WHERE org_id=$1 AND catalog_id=$2 AND id=$3 \
                 RETURNING id",
                &[
                    id(a.org),
                    id(c),
                    id(dest),
                    text(string(v, "name")?),
                    text(string(v, "description")?),
                ],
            )
            .await?;
        } else {
            auth::capacity(tx, a, "categories", 500, Some(c)).await?;
            db::execute(
                tx,
                "INSERT INTO categories(org_id,catalog_id,id,name,description,position) \
                 VALUES($1,$2,$3,$4,$5,(SELECT least(coalesce(max(position)+1,0),10000) \
                 FROM categories WHERE org_id=$1 AND catalog_id=$2))",
                &[
                    id(a.org),
                    id(c),
                    id(dest),
                    text(string(v, "name")?),
                    text(string(v, "description")?),
                ],
            )
            .await?;
        }
        auth::audit_detail(
            tx,
            a,
            "category.saved",
            dest,
            None,
            json!({"name":v["name"]}),
        )
        .await?;
        Ok(json!({"id":dest}))
    } else {
        let gone = db::one(
            tx,
            "DELETE FROM categories \
             WHERE org_id=$1 AND catalog_id=$2 AND id=$3 \
             RETURNING name",
            &[id(a.org), id(c), id(dest)],
        )
        .await?;
        auth::audit_detail(
            tx,
            a,
            "category.deleted",
            dest,
            gone["name"].as_str(),
            Value::Null,
        )
        .await?;
        Ok(json!({"ok":true}))
    }
}
pub(crate) async fn grant(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    target: Option<Uuid>,
    v: Option<&Value>,
) -> Result<Value> {
    access(tx, a, c, Level::Manage).await?;
    if let Some(v) = v {
        let conflict = if !v["userId"].is_null() {
            "(org_id,catalog_id,user_id) WHERE user_id IS NOT NULL"
        } else {
            "(org_id,catalog_id,role_id) WHERE role_id IS NOT NULL"
        };
        db::execute(
            tx,
            crate::infrastructure::database::Statement::new("")
                .push(
                    "INSERT INTO catalog_permissions(org_id,catalog_id,id,user_id,role_id,\
                     permission) \
                     VALUES($1,$2,$3,$4,$5,$6) \
                     ON CONFLICT ",
                )
                .push(conflict)
                .push(" DO UPDATE SET permission=excluded.permission"),
            &[
                id(a.org),
                id(c),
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
            "permission.saved",
            c,
            None,
            json!({"subject":subject,"level":v["permission"]}),
        )
        .await?;
    } else {
        let dest = target.ok_or_else(Error::invalid)?;
        let gone = db::one(
            tx,
            "DELETE FROM catalog_permissions \
             WHERE org_id=$1 AND catalog_id=$2 AND id=$3 \
             RETURNING coalesce(user_id,role_id) AS subject,permission",
            &[id(a.org), id(c), id(dest)],
        )
        .await?;
        let subject = auth::audit_name(tx, a, &gone["subject"]).await?;
        auth::audit_detail(
            tx,
            a,
            "permission.removed",
            c,
            None,
            json!({"subject":subject,"level":gone["permission"]}),
        )
        .await?;
    }
    Ok(json!({"ok":true}))
}
/// ADR 0041: a right on one category of the catalogue, given to a person or a
/// function, managed like the catalogue rights (catalogue level "manage").
pub(crate) async fn category_grant(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    target: Option<Uuid>,
    v: Option<&Value>,
) -> Result<Value> {
    access(tx, a, c, Level::Manage).await?;
    if let Some(v) = v {
        let category = uuid(&v["categoryId"])?;
        let row = db::one(
            tx,
            "SELECT name FROM categories WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
            &[id(a.org), id(c), id(category)],
        )
        .await?;
        let conflict = if !v["userId"].is_null() {
            "(org_id,category_id,user_id) WHERE user_id IS NOT NULL"
        } else {
            "(org_id,category_id,role_id) WHERE role_id IS NOT NULL"
        };
        db::execute(
            tx,
            crate::infrastructure::database::Statement::new("")
                .push(
                    "INSERT INTO category_permissions(org_id,category_id,id,user_id,role_id,\
                     permission) \
                     VALUES($1,$2,$3,$4,$5,$6) \
                     ON CONFLICT ",
                )
                .push(conflict)
                .push(" DO UPDATE SET permission=excluded.permission"),
            &[
                id(a.org),
                id(category),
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
            "category.permission.saved",
            c,
            None,
            json!({"subject":subject,"level":v["permission"],"category":row["name"]}),
        )
        .await?;
    } else {
        let dest = target.ok_or_else(Error::invalid)?;
        let gone = db::one(
            tx,
            "DELETE FROM category_permissions cg USING categories k \
             WHERE cg.org_id=$1 AND cg.id=$3 AND k.org_id=cg.org_id AND k.id=cg.category_id \
             AND k.catalog_id=$2 \
             RETURNING coalesce(cg.user_id,cg.role_id) AS subject,cg.permission,k.name",
            &[id(a.org), id(c), id(dest)],
        )
        .await?;
        let subject = auth::audit_name(tx, a, &gone["subject"]).await?;
        auth::audit_detail(
            tx,
            a,
            "category.permission.removed",
            c,
            None,
            json!({"subject":subject,"level":gone["permission"],"category":gone["name"]}),
        )
        .await?;
    }
    Ok(json!({"ok":true}))
}
/// Writes the translations sent with an entry, beside its name and description (ADR 0057).
/// Without any, the stored ones stay. Returns the languages that changed.
async fn save_translations(tx: &mut Tx, a: &Actor, process: Uuid, v: &Value) -> Result<String> {
    let Some(sent) = v.get("translations").filter(|sent| !sent.is_null()) else {
        return Ok(String::new());
    };
    let Some(content) = &a.content else {
        return match sent.as_object() {
            Some(texts) if texts.is_empty() => Ok(String::new()),
            _ => Err(Error::new(409, "CONTENT_LANGUAGES_OFF")),
        };
    };
    let stored = db::one(
        tx,
        "SELECT translations FROM processes WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(process)],
    )
    .await?["translations"]
        .take();
    let merged = translations::merge(content, &stored, sent, |field| {
        matches!(field, "name" | "description")
    })?;
    let changed = translations::changed(&stored, &merged);
    if !changed.is_empty() {
        // The write it goes with already counts as one change of version.
        db::execute(
            tx,
            "UPDATE processes SET translations=$3 WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(process), Param::Json(merged)],
        )
        .await?;
    }
    Ok(changed.join(", "))
}
/// Who may delete a diagram.
///
/// The diagram owner is `processes.owner_id`: the account that created the diagram, which is
/// the only per-diagram responsibility stored today (no migration). The owner keeps
/// the right while their access role still lets them edit diagrams (ADR 0032 ceiling).
/// Anyone else needs the catalog "manage" level: administrators always hold it, the catalog
/// owner holds it, and a catalog grant "manage" gives it, capped by `catalog.configure`.
/// `process_context` exposes the same decision as `deletable` so the UI never guesses.
pub(crate) fn may_delete(a: &Actor, owner: Uuid, catalog: Option<Level>, writes: bool) -> bool {
    // The owner deletes their entry while they still write in its
    // catalogue or category (level Créer).
    catalog == Some(Level::Manage) || (a.user == owner && writes)
}
async fn require_delete(tx: &mut Tx, a: &Actor, c: Uuid, p: Uuid) -> Result<()> {
    let cat = access(tx, a, c, Level::View).await?;
    let row = db::one(
        tx,
        "SELECT owner_id AS owner \
         FROM processes \
         WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
        &[id(a.org), id(c), id(p)],
    )
    .await?;
    let level = cat["permission"].as_str().and_then(Level::parse);
    let writes = super::process_access::process_access(tx, a, p, false)
        .await?
        .1;
    if !may_delete(a, uuid(&row["owner"])?, level, writes) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    if version_count(tx, a, p).await? > 0 {
        return Err(Error::new(409, "PROCESS_HAS_VERSIONS"));
    }
    Ok(())
}
/// Saved versions of an entry (they keep it from being deleted).
pub(crate) async fn version_count(tx: &mut Tx, a: &Actor, p: Uuid) -> Result<i64> {
    Ok(db::one(
        tx,
        "SELECT count(*)::int AS n \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(p)],
    )
    .await?["n"]
        .as_i64()
        .unwrap_or(0))
}
fn optional_uuid(v: &Value) -> Result<Option<Uuid>> {
    if v.is_null() {
        Ok(None)
    } else {
        uuid(v).map(Some)
    }
}
/// Category of an entry of the catalogue (sub-entries share their parent's).
async fn entry_category(tx: &mut Tx, a: &Actor, c: Uuid, process: Uuid) -> Result<Option<Uuid>> {
    let row = db::one(
        tx,
        "SELECT category_id AS \"categoryId\" \
         FROM processes \
         WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
        &[id(a.org), id(c), id(process)],
    )
    .await?;
    optional_uuid(&row["categoryId"])
}
/// Whether entries may be created in, or moved into, a category (ADR 0041): the
/// catalogue level "create" or above covers every category; otherwise a category right
/// "edit" on that very category, within the access role permission of the action. Entries
/// without a category are covered by catalogue rights only.
pub(crate) fn may_write_category(
    catalog: Option<Level>,
    category_right: Option<&str>,
    role_allows: bool,
) -> bool {
    catalog >= Some(Level::Create)
        || (matches!(category_right, Some("edit" | "create")) && role_allows)
}
async fn require_category_write(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    category: Option<Uuid>,
    ceiling: &str,
) -> Result<()> {
    let level = access(tx, a, c, Level::View).await?["permission"]
        .as_str()
        .and_then(Level::parse);
    // An unknown category gives no right here; the write then fails as before (409).
    let right = match category {
        Some(category) => db::rows(
            tx,
            "SELECT scalengi_category_right(k.org_id,k.id,$3) AS right FROM categories k \
             WHERE k.org_id=$1 AND k.catalog_id=$2 AND k.id=$4",
            &[id(a.org), id(c), id(a.user), id(category)],
        )
        .await?
        .into_iter()
        .next()
        .and_then(|row| row["right"].as_str().map(str::to_owned)),
        None => None,
    };
    if !may_write_category(level, right.as_deref(), a.can(ceiling)) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(())
}
pub(crate) async fn process(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    target: Option<Uuid>,
    v: Option<&Value>,
) -> Result<Value> {
    let dest = target.unwrap_or_else(Uuid::new_v4);
    let mut created_category = None;
    if target.is_some() {
        if v.is_some() {
            let entry = db::one(
                tx,
                "SELECT id,status FROM processes WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
                &[id(a.org), id(c), id(dest)],
            )
            .await?;
            // An archived entry is read only: only its managers may bring it back
            // (the status rule below says who).
            if entry["status"] == "archived" {
                if v.is_some_and(|v| v["status"] == "archived") {
                    return Err(Error::new(403, "MODELING_READ_ONLY"));
                }
                super::process_access::process_access(tx, a, dest, false).await?;
            } else {
                super::process_access::process_access(tx, a, dest, true).await?;
            }
        } else {
            require_delete(tx, a, c, dest).await?;
        }
    } else {
        // The category the new entry lands in (its parent's for a sub-entry).
        let category = match v.and_then(|v| v.get("parentId")).filter(|p| !p.is_null()) {
            Some(parent) => entry_category(tx, a, c, uuid(parent)?).await?,
            None => match v {
                Some(v) => optional_uuid(&v["categoryId"])?,
                None => None,
            },
        };
        require_category_write(tx, a, c, category, "catalog.create_process").await?;
        created_category = category;
    }
    // Name, status and category (which decides who reads), before and after.
    const PROCESS_STATE: &str = "SELECT p.name,p.status,k.name AS category \
                                 FROM processes p \
                                 LEFT JOIN categories k ON k.org_id=p.org_id AND k.id=p.category_id \
                                 WHERE p.org_id=$1 AND p.id=$2";
    let before = match (target, v) {
        (Some(_), Some(_)) => Some(db::one(tx, PROCESS_STATE, &[id(a.org), id(dest)]).await?),
        _ => None,
    };
    if let Some(v) = v {
        if target.is_some() {
            // Moving a top entry to another category needs a right there too.
            let current = db::one(
                tx,
                "SELECT category_id AS \"categoryId\",parent_id AS \"parentId\" \
                 FROM processes \
                 WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(dest)],
            )
            .await?;
            let wanted = optional_uuid(&v["categoryId"])?;
            let moved = optional_uuid(&current["categoryId"])? != wanted;
            if current["parentId"].is_null() && moved {
                require_category_write(tx, a, c, wanted, "process.edit").await?;
            } else if moved {
                // A sub-entry follows its parent's category: say so rather than ignore it.
                return Err(Error::new(409, "PROCESS_CATEGORY_FOLLOWS_PARENT"));
            }
            let status =
                super::process_access::allowed_status(tx, a, dest, string(v, "status")?).await?;
            let changed = db::execute(
                tx,
                "UPDATE processes p \
                 SET name=$4,description=$5,\
                 category_id=CASE WHEN p.parent_id IS NULL THEN $6 ELSE (SELECT par.category_id \
                 FROM processes par WHERE par.org_id=p.org_id AND par.id=p.parent_id) END,\
                 position=CASE WHEN p.parent_id IS NULL \
                 AND p.category_id IS DISTINCT FROM $6::uuid THEN (SELECT \
                 least(coalesce(max(s.position)+1,0),10000) FROM processes s \
                 WHERE s.org_id=p.org_id AND s.catalog_id=p.catalog_id AND s.parent_id IS NULL \
                 AND s.category_id IS NOT DISTINCT FROM $6::uuid) ELSE p.position END,status=$7,\
                 updated_at=now(),version=version+1 \
                 WHERE p.org_id=$1 AND p.catalog_id=$2 AND p.id=$3 AND p.version=$8",
                &[
                    id(a.org),
                    id(c),
                    id(dest),
                    text(string(v, "name")?),
                    text(string(v, "description")?),
                    optional_id(&v["categoryId"])?,
                    text(&status),
                    Param::Int(v["version"].as_i64().ok_or_else(Error::invalid)?),
                ],
            )
            .await?;
            if changed != 1 {
                return Err(Error::new(409, "PROCESS_VERSION_CONFLICT"));
            }
            align_branch(tx, a, dest).await?;
        } else {
            auth::capacity(tx, a, "processes", 1000, Some(c)).await?;
            // A new top diagram goes last in its category row.
            db::execute(
                tx,
                "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,description,\
                 category_id,status,position) \
                 VALUES($1,$2,$3,$4,$5,$6,$7,$8,(SELECT least(coalesce(max(position)+1,0),10000) \
                 FROM processes WHERE org_id=$1 AND catalog_id=$2 AND parent_id IS NULL \
                 AND category_id IS NOT DISTINCT FROM $7::uuid))",
                &[
                    id(a.org),
                    id(c),
                    id(dest),
                    id(a.user),
                    text(string(v, "name")?),
                    text(string(v, "description")?),
                    Param::Id(created_category),
                    text("draft"),
                ],
            )
            .await?;
            // An entry starts as a draft unless its creator may set more.
            let status =
                super::process_access::allowed_status(tx, a, dest, string(v, "status")?).await?;
            db::execute(
                tx,
                "UPDATE processes SET status=$3 WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(dest), text(&status)],
            )
            .await?;
            // Created directly under a parent, with the same checks as a placement.
            if v.get("parentId").is_some_and(|p| !p.is_null()) {
                placement(
                    tx,
                    a,
                    c,
                    dest,
                    &json!({"parentId":v["parentId"],"childrenTitle":null}),
                )
                .await?;
            }
        }
        let translated = save_translations(tx, a, dest, v).await?;
        let after = db::one(tx, PROCESS_STATE, &[id(a.org), id(dest)]).await?;
        let mut details =
            json!({"name":after["name"],"status":after["status"],"category":after["category"]});
        if !translated.is_empty() {
            details["translations"] = json!(translated);
        }
        let action = match &before {
            Some(before) => {
                auth::audit_field_changes(
                    &mut details,
                    &["name", "status", "category"],
                    before,
                    &after,
                );
                "process.metadata.saved"
            }
            None => "process.created",
        };
        auth::audit_detail(tx, a, action, dest, None, details).await?;
        Ok(json!({"id":dest}))
    } else {
        // Children move up one level: nothing is deleted with its parent.
        db::execute(
            tx,
            "UPDATE processes ch \
             SET parent_id=par.parent_id \
             FROM processes par \
             WHERE ch.org_id=$1 AND ch.parent_id=$3 AND par.org_id=$1 AND par.catalog_id=$2 \
             AND par.id=$3",
            &[id(a.org), id(c), id(dest)],
        )
        .await?;
        let gone = db::one(
            tx,
            "DELETE FROM processes WHERE org_id=$1 AND catalog_id=$2 AND id=$3 RETURNING name",
            &[id(a.org), id(c), id(dest)],
        )
        .await?;
        auth::audit_detail(
            tx,
            a,
            "process.metadata.deleted",
            dest,
            gone["name"].as_str(),
            Value::Null,
        )
        .await?;
        Ok(json!({"ok":true}))
    }
}
pub(crate) async fn favorite(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    p: Uuid,
    enabled: bool,
) -> Result<Value> {
    super::process_access::process_access(tx, a, p, false).await?;
    db::one(
        tx,
        "SELECT id FROM processes WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
        &[id(a.org), id(c), id(p)],
    )
    .await?;
    let statement = if enabled {
        "INSERT INTO favorites(org_id,user_id,process_id) \
         VALUES($1,$2,$3) \
         ON CONFLICT \
         DO NOTHING"
    } else {
        "DELETE FROM favorites WHERE org_id=$1 AND user_id=$2 AND process_id=$3"
    };
    db::execute(tx, statement, &[id(a.org), id(a.user), id(p)]).await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn directory(tx: &mut Tx, a: &Actor, c: Uuid) -> Result<Value> {
    access(tx, a, c, Level::Manage).await?;
    let mut directory = organization::directory(tx, a).await?;
    let ceilings = organization::member_ceilings(tx, a).await?;
    if let Some(members) = directory["members"].as_array_mut() {
        for member in members {
            let key = member["id"].as_str().unwrap_or("").to_owned();
            member["ceiling"] = ceilings.get(&key).cloned().unwrap_or_else(|| json!([]));
        }
    }
    Ok(directory)
}
async fn visible_ids(tx: &mut Tx, a: &Actor, c: Option<Uuid>) -> Result<Vec<Uuid>> {
    let catalogs = if let Some(c) = c {
        vec![access(tx, a, c, Level::View).await?]
    } else {
        list(tx, a).await?
    };
    catalogs.iter().map(|v| uuid(&v["id"])).collect()
}
pub(crate) async fn overview(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let catalogs = visible_ids(tx, a, None).await?;
    let params = [id(a.org), Param::Ids(catalogs.clone()), id(a.user)];
    let mut count = db::one(
        tx,
        "SELECT count(*)::int AS \"processCount\",\
         count(*) FILTER(WHERE scalengi_shown_status(org_id,id,\
         $3)='draft')::int AS \"draftCount\",\
         count(*) FILTER(WHERE scalengi_shown_status(org_id,id,\
         $3)='review')::int AS \"reviewCount\",\
         count(*) FILTER(WHERE scalengi_shown_status(org_id,id,\
         $3)='active')::int AS \"activeCount\",\
         count(*) FILTER(WHERE scalengi_shown_status(org_id,id,\
         $3)='archived')::int AS \"archivedCount\",\
         count(*) FILTER(WHERE updated_at>=now()-interval '7 days')::int AS \
         \"modifiedCount\",count(*) FILTER(WHERE owner_id=$3)::int AS \"ownedCount\",\
         count(*) FILTER(WHERE EXISTS(SELECT 1 FROM favorites f \
         WHERE f.org_id=processes.org_id AND f.process_id=processes.id \
         AND f.user_id=$3))::int AS \"favoriteCount\" \
         FROM processes \
         WHERE org_id=$1 AND catalog_id=ANY($2::uuid[]) \
         AND id IN (SELECT scalengi_readable_processes($1,$3)) AND EXISTS(SELECT 1 \
         FROM modeling_documents d WHERE d.org_id=processes.org_id AND d.id=processes.id)",
        &params,
    )
    .await?;
    count["catalogCount"] = json!(catalogs.len());
    count["recent"] = json!(shown(
        a,
        db::rows(
            tx,
            db::Statement::new("SELECT ").push(PROCESS).push(
                " \
                 FROM processes p \
                 WHERE p.org_id=$1 AND p.catalog_id=ANY($2::uuid[]) \
                 AND p.id IN (SELECT scalengi_readable_processes($1,$3)) AND EXISTS(SELECT 1 \
                 FROM modeling_documents d WHERE d.org_id=p.org_id AND d.id=p.id) \
                 ORDER BY p.updated_at DESC,p.id \
                 LIMIT 8"
            ),
            &params
        )
        .await?
    ));
    count["favorites"] = json!(shown(
        a,
        db::rows(
            tx,
            db::Statement::new("SELECT ").push(PROCESS).push(
                " \
                 FROM processes p \
                 JOIN favorites f ON f.org_id=p.org_id AND f.process_id=p.id AND f.user_id=$3 \
                 WHERE p.org_id=$1 AND p.catalog_id=ANY($2::uuid[]) \
                 AND p.id IN (SELECT scalengi_readable_processes($1,$3)) AND EXISTS(SELECT 1 \
                 FROM modeling_documents d WHERE d.org_id=p.org_id AND d.id=p.id) \
                 ORDER BY p.updated_at DESC,p.id \
                 LIMIT 8"
            ),
            &params
        )
        .await?
    ));
    // The versions waiting for the actor's decision.
    let pending = db::rows(
        tx,
        db::Statement::new("SELECT ").push(PROCESS).push(
            " \
             FROM processes p \
             WHERE p.org_id=$1 AND p.catalog_id=ANY($2::uuid[]) \
             AND p.id IN (SELECT scalengi_readable_processes($1,$3)) \
             AND scalengi_awaits_decision(p.org_id,p.id,$3) \
             ORDER BY p.updated_at DESC,p.id \
             LIMIT 50",
        ),
        &params,
    )
    .await?;
    let pending = shown(a, pending);
    count["pendingCount"] = json!(pending.len());
    count["pending"] = json!(pending.into_iter().take(8).collect::<Vec<_>>());
    Ok(count)
}
pub(crate) async fn search(tx: &mut Tx, a: &Actor, q: &Value) -> Result<Value> {
    let c = q.get("catalogId").map(uuid).transpose()?;
    let catalogs = visible_ids(tx, a, c).await?;
    let mut params = vec![
        id(a.org),
        Param::Ids(catalogs),
        id(a.user),
        db::nullable(&q["status"]),
        text(q["search"].as_str().unwrap_or("")),
        Param::Bool(q["favorites"] == "true"),
        Param::Bool(q["mine"] == "true"),
        Param::Bool(q["modified"] == "true"),
        optional_id(&q["categoryId"])?,
        Param::Bool(q["pending"] == "true"),
    ];
    // Status, favourites, mine and modified follow the home indicators, which
    // count diagrams only; a plain search also finds the entries without a diagram.
    let condition = "p.org_id=$1 AND p.catalog_id=ANY($2::uuid[]) \
                     AND p.id IN (SELECT scalengi_readable_processes($1,$3)) AND ($4::text IS NULL \
                     OR scalengi_shown_status(p.org_id,p.id,$3)=$4) AND ($5::text='' \
                     OR strpos(lower(p.name||' '||p.description),lower($5))>0 \
                     OR strpos(lower(scalengi_translations_text(\
                     scalengi_reader_translations(p.org_id,p.id,$3,p.translations),\
                     ARRAY['name','description'])),lower($5))>0) AND (NOT $6::boolean \
                     OR EXISTS(SELECT 1 FROM favorites f \
                     WHERE f.org_id=p.org_id AND f.process_id=p.id AND f.user_id=$3)) \
                     AND (NOT $7::boolean OR p.owner_id=$3) AND (NOT $8::boolean \
                     OR p.updated_at>=now()-interval '7 days') AND ($9::uuid IS NULL \
                     OR p.category_id=$9) AND (NOT $10::boolean \
                     OR scalengi_awaits_decision(p.org_id,p.id,$3)) \
                     AND (($4::text IS NULL AND NOT $6::boolean AND NOT $7::boolean \
                     AND NOT $8::boolean) \
                     OR EXISTS(SELECT 1 FROM modeling_documents d \
                     WHERE d.org_id=p.org_id AND d.id=p.id))";
    let count = db::one(
        tx,
        db::Statement::new("")
            .push("SELECT count(*)::int AS total FROM processes p WHERE ")
            .push(condition),
        &params,
    )
    .await?;
    let page = q["page"].as_i64().unwrap_or(1);
    let limit = q["limit"].as_i64().unwrap_or(24);
    params.push(Param::Int(limit));
    params.push(Param::Int((page - 1) * limit));
    let processes = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push("SELECT ")
            .push(PROCESS)
            .push(
                ",c.name AS \"catalogName\",cat.name AS \"categoryName\",\
                 CASE WHEN scalengi_can_read_process(par.org_id,par.id,\
                 $3) THEN scalengi_reader_name(par.org_id,par.id,$3,par.name) END AS \"parentName\" \
                 FROM processes p \
                 JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id \
                 LEFT JOIN categories cat ON cat.org_id=p.org_id AND cat.id=p.category_id \
                 LEFT JOIN processes par ON par.org_id=p.org_id AND par.id=p.parent_id \
                 WHERE ",
            )
            .push(condition)
            .push(" ORDER BY p.updated_at DESC,p.id LIMIT $11 OFFSET $12"),
        &params,
    )
    .await?;
    let processes = shown(a, processes);
    let categories = if let Some(c) = c {
        db::rows(
            tx,
            "SELECT c.id,c.name \
             FROM categories c \
             WHERE c.org_id=$1 AND c.catalog_id=$2 \
             AND (scalengi_can_read_catalog(c.org_id,c.catalog_id,$3) \
             OR scalengi_category_right(c.org_id,c.id,$3) IS NOT NULL \
             OR EXISTS(SELECT 1 FROM processes p \
             WHERE p.org_id=c.org_id AND p.category_id=c.id \
             AND p.id IN (SELECT scalengi_readable_processes($1,$3)))) \
             ORDER BY c.position,c.name,c.id \
             LIMIT 500",
            &[id(a.org), id(c), id(a.user)],
        )
        .await?
    } else {
        vec![]
    };
    Ok(
        json!({"processes":processes,"categories":categories,"total":count["total"],"page":page,"limit":limit}),
    )
}

pub(crate) async fn process_record(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    super::public::process_access(tx, a, process, false).await?;
    db::one(
        tx,
        db::Statement::new("")
            .push("SELECT ")
            .push(PROCESS)
            .push(" FROM processes p WHERE p.org_id=$1 AND p.id=$2"),
        &[id(a.org), id(process), id(a.user)],
    )
    .await
}

fn texts(v: &Value) -> Result<Param> {
    Ok(Param::Texts(
        v.as_array()
            .ok_or_else(Error::invalid)?
            .iter()
            .map(|v| v.as_str().map(str::to_owned).ok_or_else(Error::invalid))
            .collect::<Result<Vec<_>>>()?,
    ))
}
/// Descendants of a diagram take its category, so a branch stays in one catalog row.
async fn align_branch(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<()> {
    db::execute(
        tx,
        "WITH RECURSIVE branch(id,depth) AS (SELECT id,1 FROM processes \
         WHERE org_id=$1 AND parent_id=$2 UNION ALL SELECT p.id,b.depth+1 \
         FROM processes p JOIN branch b ON p.org_id=$1 AND p.parent_id=b.id \
         WHERE b.depth<8) \
         UPDATE processes p \
         SET category_id=(SELECT category_id FROM processes WHERE org_id=$1 AND id=$2) \
         WHERE p.org_id=$1 AND p.id IN (SELECT id FROM branch)",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(())
}
/// Whether a branch `height` levels tall fits under a parent at `parent_depth`
/// (five levels at most, as category, process group, process, activity and task).
pub(crate) fn placement_fits(parent_depth: i64, height: i64) -> bool {
    parent_depth + height <= MAX_DEPTH
}
const MAX_DEPTH: i64 = 5;
/// Puts a diagram under a parent of the same catalog, or back at the top (`parentId` null),
/// and saves the title of its sub-diagram band. The parent must be readable, must not be
/// the diagram or one of its descendants, and the whole branch must stay within 5 levels.
/// A diagram given a new parent goes last among its new siblings.
pub(crate) async fn placement(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    process: Uuid,
    v: &Value,
) -> Result<Value> {
    db::one(
        tx,
        "SELECT id FROM processes WHERE org_id=$1 AND catalog_id=$2 AND id=$3 FOR UPDATE",
        &[id(a.org), id(c), id(process)],
    )
    .await?;
    super::process_access::process_access(tx, a, process, true).await?;
    let parent = v
        .get("parentId")
        .filter(|v| !v.is_null())
        .map(uuid)
        .transpose()?;
    if let Some(parent) = parent {
        // Depth of the parent (1 for a top diagram) and whether the diagram is among its ancestors.
        let up = db::one(
            tx,
            "WITH RECURSIVE up(id,parent_id,depth) AS (SELECT id,parent_id,1 FROM processes \
             WHERE org_id=$1 AND catalog_id=$2 AND id=$3 \
             AND scalengi_can_read_process(org_id,id,$5) \
             UNION ALL SELECT p.id,p.parent_id,u.depth+1 FROM processes p \
             JOIN up u ON p.org_id=$1 AND p.id=u.parent_id WHERE u.depth<8) \
             SELECT count(*)::int AS depth,coalesce(bool_or(id=$4),false) AS cycle \
             FROM up",
            &[id(a.org), id(c), id(parent), id(process), id(a.user)],
        )
        .await?;
        let depth = up["depth"].as_i64().ok_or_else(Error::internal)?;
        if depth == 0 {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        if up["cycle"] == true {
            return Err(Error::new(409, "PROCESS_PARENT_CYCLE"));
        }
        // Height of the moved branch: 1 for a diagram without children.
        let down = db::one(
            tx,
            "WITH RECURSIVE down(id,height) AS (SELECT id,1 FROM processes \
             WHERE org_id=$1 AND id=$2 UNION ALL SELECT p.id,d.height+1 FROM processes p \
             JOIN down d ON p.org_id=$1 AND p.parent_id=d.id WHERE d.height<8) \
             SELECT max(height)::int AS height \
             FROM down",
            &[id(a.org), id(process)],
        )
        .await?;
        let height = down["height"].as_i64().ok_or_else(Error::internal)?;
        if !placement_fits(depth, height) {
            return Err(Error::new(409, "PROCESS_PARENT_TOO_DEEP"));
        }
        // Under a parent of another category, the branch changes category.
        let destination = entry_category(tx, a, c, parent).await?;
        if destination != entry_category(tx, a, c, process).await? {
            require_category_write(tx, a, c, destination, "process.edit").await?;
        }
    }
    // The former and the new parent, and the category that follows it.
    const PLACE: &str = "SELECT par.name AS parent,k.name AS category \
                         FROM processes p \
                         LEFT JOIN processes par ON par.org_id=p.org_id AND par.id=p.parent_id \
                         LEFT JOIN categories k ON k.org_id=p.org_id AND k.id=p.category_id \
                         WHERE p.org_id=$1 AND p.id=$2";
    let before = db::one(tx, PLACE, &[id(a.org), id(process)]).await?;
    db::execute(
        tx,
        "UPDATE processes p \
         SET position=CASE WHEN p.parent_id IS NOT DISTINCT FROM $4::uuid THEN \
         p.position WHEN $4::uuid IS NULL THEN (SELECT least(coalesce(max(s.position)+1,\
         0),10000) FROM processes s \
         WHERE s.org_id=$1 AND s.catalog_id=$2 AND s.parent_id IS NULL \
         AND s.category_id IS NOT DISTINCT FROM p.category_id \
         AND s.id<>p.id) ELSE (SELECT least(coalesce(max(s.position)+1,0),10000) \
         FROM processes s WHERE s.org_id=$1 AND s.parent_id=$4 AND s.id<>p.id) END,\
         parent_id=$4,children_title=$5,\
         category_id=CASE WHEN $4::uuid IS NULL THEN p.category_id ELSE (SELECT \
         par.category_id FROM processes par WHERE par.org_id=$1 AND par.id=$4) END,\
         updated_at=now() \
         WHERE p.org_id=$1 AND p.catalog_id=$2 AND p.id=$3",
        &[
            id(a.org),
            id(c),
            id(process),
            Param::Id(parent),
            db::nullable(&v["childrenTitle"]),
        ],
    )
    .await?;
    align_branch(tx, a, process).await?;
    let after = db::one(tx, PLACE, &[id(a.org), id(process)]).await?;
    let mut details = json!({"parent":after["parent"]});
    auth::audit_field_changes(&mut details, &["parent", "category"], &before, &after);
    auth::audit_detail(tx, a, "process.placement.saved", process, None, details).await?;
    Ok(json!({"ok":true}))
}
/// Order of the category rows: each listed category of the catalog gets its index.
pub(crate) async fn category_order(tx: &mut Tx, a: &Actor, c: Uuid, v: &Value) -> Result<Value> {
    access(tx, a, c, Level::Manage).await?;
    let ids = v["ids"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(uuid)
        .collect::<Result<Vec<_>>>()?;
    if ids.iter().collect::<std::collections::HashSet<_>>().len() != ids.len() {
        return Err(Error::invalid());
    }
    // The order as names, before and after, for the event; the same order is no change.
    let order = "SELECT coalesce(string_agg(name,' · ' ORDER BY position,lower(name),id),'') \
                 AS names FROM categories WHERE org_id=$1 AND catalog_id=$2";
    let before = db::one(tx, order, &[id(a.org), id(c)]).await?;
    db::execute(
        tx,
        "UPDATE categories c \
         SET position=o.position-1 \
         FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id,position) \
         WHERE c.org_id=$1 AND c.catalog_id=$2 AND c.id=o.id",
        &[id(a.org), id(c), Param::Ids(ids)],
    )
    .await?;
    let after = db::one(tx, order, &[id(a.org), id(c)]).await?;
    let clip = |value: &Value| {
        json!(
            value
                .as_str()
                .unwrap_or("")
                .chars()
                .take(4000)
                .collect::<String>()
        )
    };
    if before["names"] == after["names"] {
        auth::audit_unchanged(tx).await?;
    } else {
        auth::audit_detail(
            tx,
            a,
            "category.order.saved",
            c,
            None,
            json!({"orderBefore":clip(&before["names"]),"orderAfter":clip(&after["names"])}),
        )
        .await?;
    }
    Ok(json!({"ok":true}))
}
/// Moves a diagram to `index` among its siblings (same parent, or same category row
/// for top diagrams), as the person sees them; siblings they cannot read keep their place
/// around. Same right as a placement: editing the moved diagram. Positions are renumbered
/// from 0, which the web turns into hierarchy numbers (1.0, 1.1, 1.1.1...).
pub(crate) async fn reorder(
    tx: &mut Tx,
    a: &Actor,
    c: Uuid,
    process: Uuid,
    v: &Value,
) -> Result<Value> {
    db::one(
        tx,
        "SELECT id FROM processes WHERE org_id=$1 AND catalog_id=$2 AND id=$3 FOR UPDATE",
        &[id(a.org), id(c), id(process)],
    )
    .await?;
    super::process_access::process_access(tx, a, process, true).await?;
    let index = v["index"].as_i64().ok_or_else(Error::invalid)?;
    const SIBLINGS: &str = "FROM processes s \
                            JOIN processes me ON me.org_id=s.org_id AND me.catalog_id=s.catalog_id \
                            AND me.id=$3 \
                            WHERE s.org_id=$1 AND s.catalog_id=$2 AND s.id<>$3 \
                            AND s.parent_id IS NOT DISTINCT FROM me.parent_id AND (me.parent_id IS NOT NULL \
                            OR s.category_id IS NOT DISTINCT FROM me.category_id)";
    // Locked in id order, so two moves among the same siblings cannot deadlock.
    db::rows(
        tx,
        db::Statement::new("SELECT s.id ")
            .push(SIBLINGS)
            .push(" ORDER BY s.id FOR UPDATE OF s"),
        &[id(a.org), id(c), id(process)],
    )
    .await?;
    let siblings = db::rows(
        tx,
        db::Statement::new("SELECT s.id,scalengi_can_read_process(s.org_id,s.id,$4) AS readable ")
            .push(SIBLINGS)
            .push(" ORDER BY s.position,lower(s.name),s.id"),
        &[id(a.org), id(c), id(process), id(a.user)],
    )
    .await?;
    // Its rank before the move, among the same siblings, for the event.
    let rank = db::one(
        tx,
        db::Statement::new(
            "SELECT 1+count(*) AS rank FROM (SELECT s.position,lower(s.name) AS name,s.id ",
        )
        .push(SIBLINGS)
        .push(
            ") s, processes me WHERE me.org_id=$1 AND me.id=$3 \
             AND (s.position,s.name,s.id)<(me.position,lower(me.name),me.id)",
        ),
        &[id(a.org), id(c), id(process)],
    )
    .await?;
    let readable = siblings.iter().map(|s| s["readable"] == true);
    let ids = sibling_order(
        process,
        siblings
            .iter()
            .map(|s| uuid(&s["id"]))
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .zip(readable),
        index,
    );
    let after = ids
        .iter()
        .position(|sibling| *sibling == process)
        .map_or(json!(null), |at| json!(at + 1));
    db::execute(
        tx,
        "UPDATE processes p \
         SET position=least(o.position-1,10000) \
         FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id,position) \
         WHERE p.org_id=$1 AND p.catalog_id=$2 AND p.id=o.id",
        &[id(a.org), id(c), Param::Ids(ids)],
    )
    .await?;
    let mut details = json!({});
    auth::audit_field_changes(
        &mut details,
        &["rank"],
        &json!({"rank":rank["rank"]}),
        &json!({"rank":after}),
    );
    auth::audit_detail(tx, a, "process.position.saved", process, None, details).await?;
    Ok(json!({"ok":true}))
}
/// New order of siblings: `moved` goes before the `index`-th sibling the person can read,
/// or after the last one; siblings they cannot read keep their relative place.
pub(crate) fn sibling_order(
    moved: Uuid,
    siblings: impl IntoIterator<Item = (Uuid, bool)>,
    index: i64,
) -> Vec<Uuid> {
    let mut ids = Vec::new();
    let mut seen = 0;
    let mut placed = false;
    for (sibling, readable) in siblings {
        if readable {
            if !placed && seen == index {
                ids.push(moved);
                placed = true;
            }
            seen += 1;
        }
        ids.push(sibling);
    }
    if !placed {
        ids.push(moved);
    }
    ids
}
