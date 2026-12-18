use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json, text},
    modules::authorization::public::{self as auth, Actor, uuid},
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;
const DEFINITION: &str = "SELECT id,name,description,icon,color,attributes,\
                          attribute_groups AS \"attributeGroups\",version,created_at AS \"createdAt\",\
                          updated_at AS \"updatedAt\",restricted,\
                          scalengi_inventory_grant(org_id,id) AS access,\
                          EXISTS(SELECT 1 FROM inventory_sources s \
                          WHERE s.org_id=inventory_definitions.org_id \
                          AND s.inventory_id=inventory_definitions.id) AS fed \
                          FROM inventory_definitions \
                          WHERE org_id=$1 AND id=$2";
const OBJECT: &str = "SELECT id,inventory_id AS \"inventoryId\",values,version,\
                      created_at AS \"createdAt\",updated_at AS \"updatedAt\",\
                      (SELECT jsonb_build_object('key',s.source_key,'missing',s.missing) \
                      FROM inventory_source_objects s \
                      WHERE s.org_id=inventory_objects.org_id \
                      AND s.object_id=inventory_objects.id) AS source \
                      FROM inventory_objects \
                      WHERE org_id=$1 AND inventory_id=$2 AND id=$3";
fn attributes(v: &Value) -> Result<&Vec<Value>> {
    v["attributes"].as_array().ok_or_else(Error::invalid)
}
/// The groups to store: the given list, or none for files written.
fn attribute_groups(d: &Value) -> Value {
    match &d["attributeGroups"] {
        Value::Null => json!([]),
        value => value.clone(),
    }
}
fn conflict() -> Error {
    Error::new(409, "INVENTORY_VERSION_CONFLICT")
}
fn check_version(current: &Value, input: &Value) -> Result<()> {
    if current["version"] != input["expectedVersion"] {
        return Err(conflict());
    }
    Ok(())
}
async fn capacity(tx: &mut Tx, a: &Actor, definitions: usize, objects: usize) -> Result<()> {
    let row = db::one(
        tx,
        "SELECT (SELECT count(*) FROM inventory_definitions \
         WHERE org_id=$1) AS definitions,\
         (SELECT count(*) FROM inventory_objects WHERE org_id=$1) AS objects",
        &[id(a.org)],
    )
    .await?;
    if row["definitions"].as_u64().unwrap_or(250) + definitions as u64 > 250
        || row["objects"].as_u64().unwrap_or(10000) + objects as u64 > 10000
    {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    Ok(())
}
/// Who writes the objects of an inventory. Open inventory:
/// `inventory.edit`. Restricted one: owners and admins, and the members or roles it is
/// shared with for editing, within the access role ceiling (a role that writes diagrams
/// or inventories; a Lecteur never writes, like a catalogue grant).
pub(crate) fn may_edit(a: &Actor, d: &Value) -> bool {
    if d["restricted"] == true {
        match d["access"].as_str() {
            Some("admin") => true,
            Some("edit") => a.can("inventory.edit") || a.can("process.edit"),
            _ => false,
        }
    } else {
        a.can("inventory.edit")
    }
}
/// The definition when the actor may write its objects, else 403.
pub(crate) async fn editable(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    let d = definition(tx, a, key).await?;
    if !may_edit(a, &d) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(d)
}
/// A restricted inventory is written only by owners, admins and the members or
/// roles it is shared with for editing. Reading is filtered by row-level security.
pub(crate) async fn writable(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    let d = definition(tx, a, key).await?;
    if d["restricted"] == true && !matches!(d["access"].as_str(), Some("admin" | "edit")) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(d)
}
/// A fed inventory takes its attributes and objects from its OData source;
/// they are read-only until the source is removed.
fn fed_lock(d: &Value) -> Result<()> {
    if d["fed"] == true {
        return Err(Error::new(409, "INVENTORY_SOURCE_LOCKED"));
    }
    Ok(())
}
/// Attributes shown read-only on the page: every attribute of a fed inventory.
fn source_attributes(d: &Value) -> Result<Vec<String>> {
    if d["fed"] != true {
        return Ok(Vec::new());
    }
    attributes(d)?
        .iter()
        .map(|a| Ok(string(a, "key")?.to_owned()))
        .collect()
}
pub async fn definition(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    let mut d = db::one(tx, DEFINITION, &[id(a.org), id(key)]).await?;
    d["editable"] = json!(may_edit(a, &d) && d["fed"] != true);
    Ok(d)
}
pub(crate) async fn list(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let rows = db::rows(
        tx,
        "SELECT id,name,description,icon,color,attributes,\
         attribute_groups AS \"attributeGroups\",version,created_at AS \"createdAt\",\
         updated_at AS \"updatedAt\",restricted,\
         scalengi_inventory_grant(org_id,id) AS access,\
         EXISTS(SELECT 1 FROM inventory_sources s \
         WHERE s.org_id=inventory_definitions.org_id \
         AND s.inventory_id=inventory_definitions.id) AS fed \
         FROM inventory_definitions \
         WHERE org_id=$1 \
         ORDER BY lower(name),id \
         LIMIT 250",
        &[id(a.org)],
    )
    .await?;
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|mut d| {
            d["editable"] = json!(may_edit(a, &d) && d["fed"] != true);
            d
        })
        .collect();
    Ok(json!({"inventories":rows,"canEdit":a.can("metamodel.manage")}))
}
/// The type's attribute groups, in order; absent in earlier files means none.
fn groups(v: &Value) -> Result<Vec<Uuid>> {
    let list = match &v["attributeGroups"] {
        Value::Null => return Ok(Vec::new()),
        value => value.as_array().ok_or_else(Error::invalid)?,
    };
    if list.len() > 20 {
        return Err(Error::invalid());
    }
    let mut ids = Vec::new();
    for group in list {
        let label = string(group, "label")?.trim();
        let group_id = uuid(&group["id"])?;
        if label.is_empty() || label.chars().count() > 120 || ids.contains(&group_id) {
            return Err(Error::invalid());
        }
        ids.push(group_id);
    }
    Ok(ids)
}
/// A choice attribute carries its options and cardinality; others carry neither.
fn validate_choice(attr: &Value) -> Result<()> {
    if attr["type"] != "choice" {
        return if attr.get("options").is_some() || attr.get("choiceCardinality").is_some() {
            Err(Error::invalid())
        } else {
            Ok(())
        };
    }
    if !["single", "multiple"].contains(&string(attr, "choiceCardinality")?) {
        return Err(Error::invalid());
    }
    let options = attr["options"].as_array().ok_or_else(Error::invalid)?;
    if options.is_empty() || options.len() > 100 {
        return Err(Error::invalid());
    }
    let mut seen = HashSet::new();
    for option in options {
        let label = string(option, "label")?.trim();
        if !seen.insert(uuid(&option["id"])?) || label.is_empty() || label.chars().count() > 120 {
            return Err(Error::invalid());
        }
    }
    Ok(())
}
fn validate_structure(v: &Value) -> Result<()> {
    let mut ids = HashSet::new();
    let mut keys = HashSet::new();
    let groups = groups(v)?;
    for attr in attributes(v)? {
        validate_choice(attr)?;
        if !attr["groupId"].is_null() && !groups.contains(&uuid(&attr["groupId"])?) {
            return Err(Error::invalid());
        }
        if !ids.insert(uuid(&attr["id"])?)
            || !keys.insert(string(attr, "key")?)
            || ["__proto__", "prototype", "constructor"].contains(&string(attr, "key")?)
        {
            return Err(Error::invalid());
        }
        if attr["type"] == "relation" {
            uuid(&attr["relationInventoryId"])?;
            if !["single", "multiple"].contains(&string(attr, "relationCardinality")?) {
                return Err(Error::invalid());
            }
        } else if !attr["relationInventoryId"].is_null()
            || attr.get("relationCardinality").is_some()
        {
            return Err(Error::invalid());
        }
    }
    Ok(())
}
async fn relation_types(tx: &mut Tx, a: &Actor, v: &Value) -> Result<()> {
    for attr in attributes(v)? {
        if attr["type"] == "relation" {
            let target = uuid(&attr["relationInventoryId"])?;
            definition(tx, a, target)
                .await
                .map_err(|_| Error::new(400, "INVENTORY_RELATION_INVALID"))?;
            db::execute(
                tx,
                "INSERT INTO inventory_relation_types(org_id,inventory_id,attribute_id,\
                 target_inventory_id) \
                 VALUES($1,$2,$3,$4)",
                &[
                    id(a.org),
                    id(uuid(&v["id"])?),
                    id(uuid(&attr["id"])?),
                    id(target),
                ],
            )
            .await?;
        }
    }
    Ok(())
}
/// Attributes of the stored type that keep their key and change type in `d`.
fn type_changes<'a>(current: &'a Value, d: &'a Value) -> Result<Vec<(&'a Value, &'a Value)>> {
    let before = current["attributes"].as_array();
    Ok(attributes(d)?
        .iter()
        .filter_map(|new| {
            let old = before?.iter().find(|old| old["id"] == new["id"])?;
            (old["type"] != new["type"] && old["key"] == new["key"]).then_some((old, new))
        })
        .collect())
}
fn empty_value(value: &Value) -> bool {
    value.is_null() || value == "" || value.as_array().is_some_and(Vec::is_empty)
}
/// For each changed attribute, the objects whose value cannot be
/// converted: the first five by name, and how many in all. An object's name is its
/// `title` attribute, else its first attribute, as the lists show it.
fn conversion_blockers(
    d: &Value,
    changes: &[(&Value, &Value)],
    existing: &[Value],
) -> Result<Vec<Value>> {
    let attributes = d["attributes"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let title = attributes
        .iter()
        .find(|a| a["key"] == "title")
        .or_else(|| attributes.first())
        .and_then(|a| a["key"].as_str())
        .unwrap_or("title");
    let mut blockers = Vec::new();
    for (old, new) in changes {
        let name = string(new, "key")?;
        let objects: Vec<&Value> = existing
            .iter()
            .filter(|item| {
                item["values"].get(name).is_some_and(|value| {
                    !empty_value(value) && convert_value(old, new, value).is_none()
                })
            })
            .collect();
        if objects.is_empty() {
            continue;
        }
        let mut named: Vec<Value> = objects
            .iter()
            .map(|item| json!({"id": item["id"], "name": item["values"][title].as_str().unwrap_or("")}))
            .collect();
        named.sort_by(|x, y| {
            x["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&y["name"].as_str().unwrap_or("").to_lowercase())
        });
        named.truncate(5);
        blockers.push(json!({
            "attributeId": new["id"],
            "attribute": new["label"].as_str().filter(|l| !l.is_empty()).unwrap_or(name),
            "objects": named,
            "count": objects.len(),
        }));
    }
    Ok(blockers)
}
/// What saving `v` would refuse to convert, without saving anything.
pub(crate) async fn conversion_check(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    a.require("metamodel.manage")?;
    let d = &v["definition"];
    if uuid(&d["id"])? != key {
        return Err(Error::invalid());
    }
    let current = writable(tx, a, key).await?;
    let existing = db::rows(
        tx,
        "SELECT id,values FROM inventory_objects WHERE org_id=$1 AND inventory_id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    let changes = type_changes(&current, d)?;
    Ok(json!({ "blockers": conversion_blockers(d, &changes, &existing)? }))
}
pub(crate) async fn save_definition(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    a.require("metamodel.manage")?;
    let d = &v["definition"];
    if uuid(&d["id"])? != key {
        return Err(Error::invalid());
    }
    validate_structure(d)?;
    let current = db::rows(tx, DEFINITION, &[id(a.org), id(key)]).await?;
    // What changed in the structure, by attribute name.
    let mut details = json!({"name":d["name"]});
    let labels = |v: &Value| -> Vec<String> {
        v["attributes"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|a| a["label"].as_str().or(a["key"].as_str()).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default()
    };
    match current.first() {
        Some(current) => {
            auth::audit_field_changes(
                &mut details,
                &["name", "description", "icon", "color"],
                current,
                d,
            );
            auth::audit_list_changes(&mut details, "attributes", &labels(current), &labels(d));
            let retyped: Vec<String> = type_changes(current, d)?
                .iter()
                .filter_map(|(_, new)| new["label"].as_str().map(str::to_owned))
                .collect();
            if !retyped.is_empty() {
                details["attributesRetyped"] = json!(retyped.join(", "));
            }
        }
        None => details["creation"] = json!(true),
    }
    if let Some(current) = current.first() {
        writable(tx, a, key).await?;
        check_version(current, v)?;
        // Name, icon and colour stay editable; the attributes follow the feed.
        if current["fed"] == true && current["attributes"] != d["attributes"] {
            return Err(Error::new(409, "INVENTORY_SOURCE_LOCKED"));
        }
        let mut existing = db::rows(
            tx,
            "SELECT id,values FROM inventory_objects WHERE org_id=$1 AND inventory_id=$2",
            &[id(a.org), id(key)],
        )
        .await?;
        // An attribute that changes type keeps its values, converted when possible.
        let changes = type_changes(current, d)?;
        if !conversion_blockers(d, &changes, &existing)?.is_empty() {
            return Err(Error::new(400, "INVENTORY_VALUE_CONVERSION"));
        }
        for item in &mut existing {
            let mut changed = false;
            let values = item["values"].as_object_mut().ok_or_else(Error::invalid)?;
            for (old, new) in &changes {
                let name = string(new, "key")?;
                let Some(value) = values.get(name) else {
                    continue;
                };
                let converted = if empty_value(value) {
                    None
                } else {
                    Some(
                        convert_value(old, new, value)
                            .ok_or_else(|| Error::new(400, "INVENTORY_VALUE_CONVERSION"))?,
                    )
                };
                if converted.as_ref() != Some(value) {
                    changed = true;
                    match converted {
                        Some(converted) => values.insert(name.to_owned(), converted),
                        None => values.remove(name),
                    };
                }
            }
            if changed {
                db::execute(
                    tx,
                    "UPDATE inventory_objects \
                     SET values=$4,version=version+1,updated_at=clock_timestamp() \
                     WHERE org_id=$1 AND inventory_id=$2 AND id=$3",
                    &[
                        id(a.org),
                        id(key),
                        id(uuid(&item["id"])?),
                        json(&item["values"]),
                    ],
                )
                .await?;
            }
        }
        for item in &existing {
            validate_values(
                tx,
                a,
                d,
                uuid(&item["id"])?,
                &item["values"],
                &item["values"],
            )
            .await?;
        }
        db::execute(
            tx,
            "DELETE FROM inventory_relations WHERE org_id=$1 AND inventory_id=$2",
            &[id(a.org), id(key)],
        )
        .await?;
        db::execute(
            tx,
            "DELETE FROM inventory_relation_types WHERE org_id=$1 AND inventory_id=$2",
            &[id(a.org), id(key)],
        )
        .await?;
        db::execute(
            tx,
            "UPDATE inventory_definitions \
             SET name=$3,description=$4,icon=$5,color=$6,attributes=$7,attribute_groups=$8,\
             version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND id=$2",
            &[
                id(a.org),
                id(key),
                text(string(d, "name")?),
                text(string(d, "description")?),
                text(string(d, "icon")?),
                text(string(d, "color")?),
                json(&d["attributes"]),
                json(&attribute_groups(d)),
            ],
        )
        .await?;
        relation_types(tx, a, d).await?;
        for item in existing {
            write_relations(tx, a, d, uuid(&item["id"])?, &item["values"]).await?;
        }
    } else {
        if !v["expectedVersion"].is_null() {
            return Err(conflict());
        }
        capacity(tx, a, 1, 0).await?;
        db::execute(
            tx,
            "INSERT INTO inventory_definitions(org_id,id,name,description,icon,color,\
             attributes,attribute_groups) \
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            &[
                id(a.org),
                id(key),
                text(string(d, "name")?),
                text(string(d, "description")?),
                text(string(d, "icon")?),
                text(string(d, "color")?),
                json(&d["attributes"]),
                json(&attribute_groups(d)),
            ],
        )
        .await?;
        relation_types(tx, a, d).await?;
    }
    auth::audit_detail(tx, a, "inventory.definition.saved", key, None, details).await?;
    definition(tx, a, key).await
}
pub(crate) async fn delete_definition(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    a.require("metamodel.manage")?;
    let gone = writable(tx, a, key).await?;
    check_version(&gone, v)?;
    // Refuse deletion if it would drop any objects, incoming relation type or saved recipe.
    db::execute(
        tx,
        "DELETE FROM inventory_relation_types WHERE org_id=$1 AND inventory_id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    db::execute(
        tx,
        "DELETE FROM inventory_definitions WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "inventory.definition.deleted",
        key,
        gone["name"].as_str(),
        Value::Null,
    )
    .await?;
    Ok(json!({"ok":true}))
}
fn targets(attr: &Value, value: &Value) -> Result<Vec<Uuid>> {
    let ids = if value.is_null() || value == "" {
        vec![]
    } else if let Some(s) = value.as_str() {
        vec![Uuid::parse_str(s).map_err(|_| Error::invalid())?]
    } else if let Some(arr) = value.as_array() {
        arr.iter().map(uuid).collect::<Result<Vec<_>>>()?
    } else {
        return Err(Error::invalid());
    };
    if (attr["relationCardinality"] == "single" && (ids.len() > 1 || value.is_array()))
        || (attr["relationCardinality"] == "multiple" && !value.is_null() && !value.is_array())
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err(Error::new(400, "INVENTORY_RELATION_INVALID"));
    }
    Ok(ids)
}
/// A calendar date `YYYY-MM-DD`, as the date field writes it.
fn valid_date(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    let [year, month, day] = parts.as_slice() else {
        return false;
    };
    if year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        year.parse::<u32>(),
        month.parse::<u32>(),
        day.parse::<u32>(),
    ) else {
        return false;
    };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}
/// A date written `YYYY-MM-DD` or `DD/MM/YYYY`, as `YYYY-MM-DD`.
fn to_date(value: &str) -> Option<String> {
    if valid_date(value) {
        return Some(value.to_owned());
    }
    let parts = value
        .split('/')
        .map(|part| part.parse::<u32>().ok().filter(|_| part.len() <= 4))
        .collect::<Option<Vec<_>>>()?;
    let [day, month, year] = parts.as_slice() else {
        return None;
    };
    let date = format!("{year:04}-{month:02}-{day:02}");
    (*year >= 1000 && valid_date(&date)).then_some(date)
}
/// A stored value under the attribute's new type, or None when it cannot be kept.
/// Text becomes a date, an address, a number or an option (matched by label, case ignored,
/// or by id; split on `,` or `;` for a multiple choice); an option becomes its label.
/// Other changes keep the value as it is, and the usual checks then accept or refuse it.
fn convert_value(old: &Value, new: &Value, value: &Value) -> Option<Value> {
    let textual = |kind: &str| matches!(kind, "text" | "long_text");
    let (from, to) = (old["type"].as_str()?, new["type"].as_str()?);
    if textual(from) && !textual(to) && to != "relation" {
        let text = value.as_str()?.trim();
        return match to {
            "date" => to_date(text).map(Value::String),
            "url" => valid_url(text).then(|| json!(text)),
            "number" => {
                let text = text.replace(',', ".");
                text.parse::<i64>().map(Value::from).ok().or_else(|| {
                    text.parse::<f64>()
                        .ok()
                        .and_then(|n| serde_json::Number::from_f64(n).map(Value::Number))
                })
            }
            "boolean" => match text.to_lowercase().as_str() {
                "true" | "oui" | "yes" | "sí" | "si" | "1" => Some(json!(true)),
                "false" | "non" | "no" | "0" => Some(json!(false)),
                _ => None,
            },
            "choice" => {
                let options = new["options"].as_array()?;
                let find = |part: &str| {
                    let part = part.trim();
                    options
                        .iter()
                        .find(|o| {
                            o["id"] == part
                                || o["label"]
                                    .as_str()
                                    .is_some_and(|l| l.trim().to_lowercase() == part.to_lowercase())
                        })
                        .map(|o| o["id"].clone())
                };
                if new["choiceCardinality"] == "multiple" {
                    let mut ids: Vec<Value> = Vec::new();
                    for part in text.split([',', ';']).filter(|p| !p.trim().is_empty()) {
                        let found = find(part)?;
                        if !ids.contains(&found) {
                            ids.push(found);
                        }
                    }
                    Some(Value::Array(ids))
                } else {
                    find(text)
                }
            }
            _ => None,
        };
    }
    if from == "choice" && textual(to) {
        let options = old["options"].as_array()?;
        let label = |id: &Value| {
            options
                .iter()
                .find(|o| o["id"] == *id)
                .and_then(|o| o["label"].as_str())
                .map(str::to_owned)
        };
        let labels = match value {
            Value::Array(ids) => ids.iter().map(label).collect::<Option<Vec<_>>>()?,
            id => vec![label(id)?],
        };
        return Some(json!(labels.join(", ")));
    }
    if textual(to) && (value.is_number() || value.is_boolean()) {
        return Some(json!(value.to_string()));
    }
    Some(value.clone())
}
/// An absolute web address; other schemes (javascript:, data:…) are refused.
fn valid_url(value: &str) -> bool {
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"));
    value.len() <= 2000
        && rest.is_some_and(|rest| {
            let host = rest.split(['/', '?', '#']).next().unwrap_or("");
            !host.is_empty() && !value.chars().any(char::is_whitespace)
        })
}
/// Option ids of the attribute; one string (single) or a list without duplicates.
fn valid_choice(attr: &Value, value: &Value) -> bool {
    let known = |id: &Value| {
        attr["options"]
            .as_array()
            .is_some_and(|options| options.iter().any(|option| option["id"] == *id))
    };
    match (attr["choiceCardinality"].as_str(), value) {
        (Some("single"), Value::String(_)) => known(value),
        (Some("multiple"), Value::Array(ids)) => {
            ids.iter().all(known) && ids.iter().collect::<HashSet<_>>().len() == ids.len()
        }
        _ => false,
    }
}
/// `kept`: the values stored before this change. A relation to an object of an inventory
/// the actor cannot see cannot be checked; it is kept only if it was already stored.
pub(crate) async fn validate_values(
    tx: &mut Tx,
    a: &Actor,
    d: &Value,
    key: Uuid,
    v: &Value,
    kept: &Value,
) -> Result<()> {
    let values = v.as_object().ok_or_else(Error::invalid)?;
    let attrs = attributes(d)?;
    if values.len() > 100
        || values
            .keys()
            .any(|key| !attrs.iter().any(|attr| attr["key"] == key.as_str()))
    {
        return Err(Error::invalid());
    }
    for attr in attrs {
        let value = &v[string(attr, "key")?];
        let empty = value.is_null() || value == "" || value.as_array().is_some_and(Vec::is_empty);
        if attr["required"] == true && empty {
            return Err(Error::new(400, "INVENTORY_VALUE_INVALID"));
        }
        if empty {
            continue;
        }
        let valid = match string(attr, "type")? {
            "text" | "long_text" => value.is_string(),
            "number" => value.is_number(),
            "boolean" => value.is_boolean(),
            "date" => value.as_str().is_some_and(valid_date),
            "url" => value.as_str().is_some_and(valid_url),
            "choice" => valid_choice(attr, value),
            "relation" => {
                let target = uuid(&attr["relationInventoryId"])?;
                let hidden = db::rows(tx, DEFINITION, &[id(a.org), id(target)])
                    .await?
                    .is_empty();
                let previous = if hidden {
                    targets(attr, &kept[string(attr, "key")?]).unwrap_or_default()
                } else {
                    Vec::new()
                };
                for target_id in targets(attr, value)? {
                    if target_id == key
                        || (!previous.contains(&target_id)
                            && db::rows(tx, OBJECT, &[id(a.org), id(target), id(target_id)])
                                .await?
                                .is_empty())
                    {
                        return Err(Error::new(400, "INVENTORY_RELATION_INVALID"));
                    }
                }
                true
            }
            _ => false,
        };
        if !valid {
            return Err(Error::new(400, "INVENTORY_VALUE_INVALID"));
        }
    }
    Ok(())
}
async fn write_relations(tx: &mut Tx, a: &Actor, d: &Value, key: Uuid, v: &Value) -> Result<()> {
    for attr in attributes(d)? {
        if attr["type"] == "relation" {
            for target in targets(attr, &v[string(attr, "key")?])? {
                db::execute(
                    tx,
                    "INSERT INTO inventory_relations(org_id,inventory_id,source_id,attribute_id,\
                     target_inventory_id,target_id) \
                     VALUES($1,$2,$3,$4,$5,$6)",
                    &[
                        id(a.org),
                        id(uuid(&d["id"])?),
                        id(key),
                        id(uuid(&attr["id"])?),
                        id(uuid(&attr["relationInventoryId"])?),
                        id(target),
                    ],
                )
                .await?;
            }
        }
    }
    Ok(())
}
/// Keys of the relation attributes whose target inventory the actor cannot see.
/// Their values (object identifiers) never leave the server; a save
/// keeps them as stored.
async fn hidden_relations(tx: &mut Tx, a: &Actor, d: &Value) -> Result<Vec<String>> {
    let mut hidden = Vec::new();
    for attr in attributes(d)? {
        if attr["type"] != "relation" {
            continue;
        }
        let target = uuid(&attr["relationInventoryId"])?;
        if db::rows(tx, DEFINITION, &[id(a.org), id(target)])
            .await?
            .is_empty()
        {
            hidden.push(string(attr, "key")?.to_owned());
        }
    }
    Ok(hidden)
}
fn strip(item: &mut Value, hidden: &[String]) {
    if let Some(values) = item["values"].as_object_mut() {
        for key in hidden {
            values.remove(key);
        }
    }
}
pub async fn object(tx: &mut Tx, a: &Actor, inventory: Uuid, key: Uuid) -> Result<Value> {
    let d = definition(tx, a, inventory).await?;
    let mut item = db::one(tx, OBJECT, &[id(a.org), id(inventory), id(key)]).await?;
    strip(&mut item, &hidden_relations(tx, a, &d).await?);
    Ok(item)
}
pub(crate) async fn save_object(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    let d = editable(tx, a, inventory).await?;
    fed_lock(&d)?;
    let existing = db::rows(tx, OBJECT, &[id(a.org), id(inventory), id(key)]).await?;
    let kept = existing
        .first()
        .map(|current| current["values"].clone())
        .unwrap_or(Value::Null);
    // Relations into an inventory the editor cannot see were never shown to them;
    // they stay as stored.
    let mut v = v.clone();
    for key in hidden_relations(tx, a, &d).await? {
        let values = v["values"].as_object_mut().ok_or_else(Error::invalid)?;
        // A value the editor could not have seen is either the stored one or forged.
        if let Some(sent) = values.get(&key).filter(|value| !value.is_null())
            && kept.get(&key) != Some(sent)
        {
            return Err(Error::new(400, "INVENTORY_RELATION_INVALID"));
        }
        match kept.get(&key).filter(|value| !value.is_null()) {
            Some(value) => {
                values.insert(key, value.clone());
            }
            None => {
                values.remove(&key);
            }
        }
    }
    let v = &v;
    validate_values(tx, a, &d, key, &v["values"], &kept).await?;
    if let Some(current) = existing.first() {
        check_version(current, v)?;
        db::execute(
            tx,
            "UPDATE inventory_objects \
             SET values=$4,version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND inventory_id=$2 AND id=$3",
            &[id(a.org), id(inventory), id(key), json(&v["values"])],
        )
        .await?;
    } else {
        if !v["expectedVersion"].is_null() {
            return Err(conflict());
        }
        capacity(tx, a, 0, 1).await?;
        db::execute(
            tx,
            "INSERT INTO inventory_objects(org_id,inventory_id,id,values) VALUES($1,$2,$3,$4)",
            &[id(a.org), id(inventory), id(key), json(&v["values"])],
        )
        .await?;
    }
    db::execute(
        tx,
        "DELETE FROM inventory_relations WHERE org_id=$1 AND source_id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    write_relations(tx, a, &d, key, &v["values"]).await?;
    auth::audit_detail(
        tx,
        a,
        "inventory.object.saved",
        key,
        v["values"]["name"].as_str(),
        json!({"inventory":d["name"]}),
    )
    .await?;
    object(tx, a, inventory, key).await
}
pub(crate) async fn delete_object(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    key: Uuid,
    v: &Value,
) -> Result<Value> {
    let d = editable(tx, a, inventory).await?;
    fed_lock(&d)?;
    let gone = object(tx, a, inventory, key).await?;
    check_version(&gone, v)?;
    db::execute(
        tx,
        "DELETE FROM inventory_relations WHERE org_id=$1 AND source_id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    db::execute(
        tx,
        "DELETE FROM inventory_objects WHERE org_id=$1 AND inventory_id=$2 AND id=$3",
        &[id(a.org), id(inventory), id(key)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "inventory.object.deleted",
        key,
        gone["values"]["name"].as_str(),
        json!({"inventory":d["name"]}),
    )
    .await?;
    Ok(json!({"ok":true}))
}
pub async fn page_with_values(
    tx: &mut Tx,
    a: &Actor,
    key: Uuid,
    q: &Value,
    overlays: &Value,
) -> Result<Value> {
    let d = definition(tx, a, key).await?;
    let search = string(q, "search")?;
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    let keys = attributes(&d)?
        .iter()
        .filter(|a| a["type"] != "relation" && a["type"] != "choice")
        .map(|a| Ok(string(a, "key")?.to_owned()))
        .collect::<Result<Vec<_>>>()?;
    let mut params = vec![
        id(a.org),
        id(key),
        text(search),
        Param::Texts(keys),
        json(overlays),
    ];
    // Server-side filters and sort; absent from the plain search query, which keeps its order.
    let filters = super::list_query::filters(&d, q, &mut params)?;
    let sql = "SELECT id,inventory_id AS \"inventoryId\",values,version,\
               created_at AS \"createdAt\",updated_at AS \"updatedAt\",\
               (SELECT jsonb_build_object('key',s.source_key,'missing',s.missing) \
               FROM inventory_source_objects s \
               WHERE s.org_id=$1 AND s.object_id=o.id) AS source \
               FROM (SELECT id,inventory_id,values || COALESCE($5::jsonb->id::text,\
               '{}'::jsonb) AS values,version,created_at,updated_at FROM inventory_objects \
               WHERE org_id=$1 AND inventory_id=$2) o \
               WHERE ($3='' OR EXISTS(SELECT 1 FROM jsonb_each_text(o.values) f \
               WHERE f.key=ANY($4) AND strpos(lower(f.value),lower($3))>0))";
    let selection = db::Statement::new(sql).append(&filters);
    let total = db::one(
        tx,
        db::Statement::new("SELECT count(*) AS total FROM (")
            .append(&selection)
            .push(") s"),
        &params,
    )
    .await?;
    // Bound after the count: a cached statement must always receive exactly its parameters.
    let order = super::list_query::order(&d, q, &mut params)?;
    params.push(Param::Int(limit));
    let limit_index = params.len();
    params.push(Param::Int((page - 1) * limit));
    let offset_index = params.len();
    let rows = db::rows(
        tx,
        selection
            .append(&order)
            .push(" LIMIT $")
            .number(limit_index)
            .push(" OFFSET $")
            .number(offset_index),
        &params,
    )
    .await?;
    let hidden = hidden_relations(tx, a, &d).await?;
    let mut rows = rows;
    for row in &mut rows {
        strip(row, &hidden);
    }
    let source_ids = rows
        .iter()
        .map(|o| uuid(&o["id"]))
        .collect::<Result<Vec<_>>>()?;
    let targets = db::rows(
        tx,
        "SELECT DISTINCT o.id,\
         coalesce(o.values->>coalesce((SELECT attr->>'key' \
         FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
         LIMIT 1),d.attributes->0->>'key'),o.id::text) AS title \
         FROM inventory_relations r \
         JOIN inventory_objects o ON o.org_id=r.org_id AND o.id=r.target_id \
         JOIN inventory_definitions d ON d.org_id=o.org_id AND d.id=o.inventory_id \
         WHERE r.org_id=$1 AND r.source_id=ANY($2)",
        &[id(a.org), Param::Ids(source_ids)],
    )
    .await?;
    let titles = targets
        .into_iter()
        .map(|t| Ok((string(&t, "id")?.to_owned(), t["title"].clone())))
        .collect::<Result<serde_json::Map<String, Value>>>()?;
    Ok(
        json!({"inventory":d,"items":rows,"titles":titles,"total":total["total"],"page":page,"limit":limit,"sourceAttributes":source_attributes(&d)?}),
    )
}
pub(crate) async fn export(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let mut definitions = list(tx, a).await?["inventories"]
        .as_array()
        .ok_or_else(Error::internal)?
        .clone();
    // The portable format carries the structure, not who may see it.
    for d in &mut definitions {
        let d = d.as_object_mut().ok_or_else(Error::internal)?;
        for key in ["version", "restricted", "access", "fed", "editable"] {
            d.remove(key);
        }
    }
    let mut rows = db::rows(
        tx,
        "SELECT id,inventory_id AS \"inventoryId\",values,created_at AS \"createdAt\",\
         updated_at AS \"updatedAt\" \
         FROM inventory_objects \
         WHERE org_id=$1 \
         ORDER BY id \
         LIMIT 10000",
        &[id(a.org)],
    )
    .await?;
    // No identifier of an object the reader cannot see.
    let mut hidden = std::collections::HashMap::new();
    for d in &definitions {
        hidden.insert(
            d["id"].as_str().unwrap_or("").to_owned(),
            hidden_relations(tx, a, d).await?,
        );
    }
    for row in &mut rows {
        let keys = hidden
            .get(row["inventoryId"].as_str().unwrap_or(""))
            .cloned()
            .unwrap_or_default();
        strip(row, &keys);
    }
    let org = db::one(
        tx,
        "SELECT name,clock_timestamp() AS date FROM organizations WHERE id=$1",
        &[id(a.org)],
    )
    .await?;
    // Layers travel with the types the reader exports.
    let layers = super::layers::layers(tx, a).await?["layers"].clone();
    // The file leaves the application: who took it, and how much, stays in the trail.
    auth::audit_detail(
        tx,
        a,
        "inventory.exported",
        a.org,
        None,
        json!({"format":"json","types":definitions.len(),"objects":rows.len()}),
    )
    .await?;
    Ok(
        json!({"schemaVersion":1,"id":a.org,"name":org["name"],"createdAt":org["date"],"updatedAt":org["date"],"inventories":definitions,"items":rows,"layers":layers}),
    )
}
pub(crate) async fn import(tx: &mut Tx, a: &Actor, v: &Value) -> Result<Value> {
    a.require("metamodel.manage")?;
    let r = &v["repository"];
    let defs = attributes(&json!({"attributes":r["inventories"]}))?.clone();
    let items = r["items"].as_array().ok_or_else(Error::invalid)?;
    capacity(tx, a, defs.len(), items.len()).await?;
    let mut seen = HashSet::new();
    for d in &defs {
        validate_structure(d)?;
        let key = uuid(&d["id"])?;
        if !seen.insert(key)
            || !db::rows(tx, DEFINITION, &[id(a.org), id(key)])
                .await?
                .is_empty()
        {
            return Err(Error::new(409, "INVENTORY_IMPORT_CONFLICT"));
        }
        db::execute(
            tx,
            "INSERT INTO inventory_definitions(org_id,id,name,description,icon,color,\
             attributes,attribute_groups,created_at,updated_at) \
             VALUES($1,$2,$3,$4,$5,$6,$7,$10,$8::text::timestamptz,$9::text::timestamptz)",
            &[
                id(a.org),
                id(key),
                text(string(d, "name")?),
                text(string(d, "description")?),
                text(string(d, "icon")?),
                text(string(d, "color")?),
                json(&d["attributes"]),
                text(string(d, "createdAt")?),
                text(string(d, "updatedAt")?),
                json(&attribute_groups(d)),
            ],
        )
        .await?;
    }
    for d in &defs {
        relation_types(tx, a, d).await?;
    }
    // Every target inventory must be writable by the actor, like a single
    // object save; `metamodel.manage` alone does not open a restricted inventory.
    let mut targets = HashSet::new();
    for item in items {
        let target = uuid(&item["inventoryId"])?;
        if targets.insert(target) {
            writable(tx, a, target).await?;
        }
    }
    seen.clear();
    for item in items {
        let key = uuid(&item["id"])?;
        if !seen.insert(key)
            || !db::rows(
                tx,
                "SELECT id FROM inventory_objects WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(key)],
            )
            .await?
            .is_empty()
        {
            return Err(Error::new(409, "INVENTORY_IMPORT_CONFLICT"));
        }
        db::execute(
            tx,
            "INSERT INTO inventory_objects(org_id,inventory_id,id,values,created_at,\
             updated_at) \
             VALUES($1,$2,$3,$4,$5::text::timestamptz,$6::text::timestamptz)",
            &[
                id(a.org),
                id(uuid(&item["inventoryId"])?),
                id(key),
                json(&item["values"]),
                text(string(item, "createdAt")?),
                text(string(item, "updatedAt")?),
            ],
        )
        .await?;
    }
    for item in items {
        let d = definition(tx, a, uuid(&item["inventoryId"])?).await?;
        validate_values(tx, a, &d, uuid(&item["id"])?, &item["values"], &Value::Null).await?;
        write_relations(tx, a, &d, uuid(&item["id"])?, &item["values"]).await?;
    }
    super::layers::import_layers(tx, a, r).await?;
    auth::audit_detail(
        tx,
        a,
        "inventory.imported",
        a.org,
        None,
        json!({"inventories":defs.len(),"objects":items.len()}),
    )
    .await?;
    Ok(json!({"inventories":defs.len(),"objects":items.len()}))
}
#[cfg(test)]
mod tests {
    use super::{convert_value, to_date, valid_choice, valid_date, valid_url, validate_structure};
    use serde_json::{Value, json};

    #[test]
    fn dates_are_calendar_days() {
        assert!(valid_date("2026-12-05"));
        assert!(valid_date("2024-02-29"));
        assert!(!valid_date("2026-02-29"));
        assert!(!valid_date("2026-13-01"));
        assert!(!valid_date("2026-1-01"));
        assert!(!valid_date("05/12/2026"));
        assert!(!valid_date("2026-12-05T10:00:00Z"));
    }

    #[test]
    fn urls_are_web_addresses() {
        assert!(valid_url("https://example.com"));
        assert!(valid_url("http://intranet/app?id=1"));
        assert!(!valid_url("javascript:alert(1)"));
        assert!(!valid_url("https://"));
        assert!(!valid_url("ftp://example.com"));
        assert!(!valid_url("https://exa mple.com"));
    }

    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";
    const G: &str = "00000000-0000-4000-8000-0000000000aa";

    fn choice(cardinality: &str) -> Value {
        json!({"type":"choice","choiceCardinality":cardinality,"options":[{"id":A,"label":"A"},{"id":B,"label":"B"}]})
    }

    #[test]
    fn choices_store_known_option_ids() {
        assert!(valid_choice(&choice("single"), &json!(A)));
        assert!(!valid_choice(&choice("single"), &json!([A])));
        assert!(!valid_choice(
            &choice("single"),
            &json!("00000000-0000-4000-8000-000000000009")
        ));
        assert!(valid_choice(&choice("multiple"), &json!([A, B])));
        assert!(!valid_choice(&choice("multiple"), &json!([A, A])));
        assert!(!valid_choice(&choice("multiple"), &json!(A)));
    }

    #[test]
    fn dates_convert_from_text() {
        assert_eq!(to_date("2026-12-05").as_deref(), Some("2026-12-05"));
        assert_eq!(to_date("5/12/2026").as_deref(), Some("2026-12-05"));
        assert_eq!(to_date("31/02/2026"), None);
        assert_eq!(to_date("12/2026"), None);
        assert_eq!(to_date("demain"), None);
    }

    #[test]
    fn values_follow_a_change_of_type() {
        let text = json!({"type":"text"});
        let typed = |kind: &str| json!({"type":kind});
        assert_eq!(
            convert_value(&text, &typed("date"), &json!(" 05/12/2026 ")),
            Some(json!("2026-12-05"))
        );
        assert_eq!(
            convert_value(&text, &typed("date"), &json!("bientôt")),
            None
        );
        assert_eq!(
            convert_value(&text, &typed("url"), &json!("https://example.com")),
            Some(json!("https://example.com"))
        );
        assert_eq!(
            convert_value(&text, &typed("number"), &json!("12")),
            Some(json!(12))
        );
        assert_eq!(
            convert_value(&text, &typed("number"), &json!("1,5")),
            Some(json!(1.5))
        );
        assert_eq!(
            convert_value(&text, &typed("number"), &json!("douze")),
            None
        );
        assert_eq!(
            convert_value(&text, &typed("boolean"), &json!("Oui")),
            Some(json!(true))
        );
        assert_eq!(
            convert_value(&text, &choice("single"), &json!(" a ")),
            Some(json!(A))
        );
        assert_eq!(
            convert_value(&text, &choice("single"), &json!(B)),
            Some(json!(B))
        );
        assert_eq!(convert_value(&text, &choice("single"), &json!("C")), None);
        assert_eq!(
            convert_value(&text, &choice("multiple"), &json!("A; b, A")),
            Some(json!([A, B]))
        );
        assert_eq!(
            convert_value(&choice("multiple"), &text, &json!([B, A])),
            Some(json!("B, A"))
        );
        assert_eq!(
            convert_value(&typed("number"), &text, &json!(3)),
            Some(json!("3"))
        );
        assert_eq!(
            convert_value(&text, &typed("long_text"), &json!("libre")),
            Some(json!("libre"))
        );
    }

    fn attribute(extra: Value) -> Value {
        let mut attr = json!({"id":A,"key":"name","label":"Name","type":"text","required":false});
        if let Value::Object(extra) = extra {
            for (k, v) in extra {
                attr[k] = v;
            }
        }
        attr
    }

    #[test]
    fn structure_checks_groups_and_options() {
        let grouped = json!({"attributeGroups":[{"id":G,"label":"General"}],"attributes":[attribute(json!({"groupId":G}))]});
        assert!(validate_structure(&grouped).is_ok());
        let unknown = json!({"attributeGroups":[],"attributes":[attribute(json!({"groupId":G}))]});
        assert!(validate_structure(&unknown).is_err());
        let earlier = json!({"attributes":[attribute(json!({}))]});
        assert!(validate_structure(&earlier).is_ok());
        let twice = json!({"attributeGroups":[{"id":G,"label":"A"},{"id":G,"label":"B"}],"attributes":[attribute(json!({}))]});
        assert!(validate_structure(&twice).is_err());
        let blank =
            json!({"attributeGroups":[{"id":G,"label":"  "}],"attributes":[attribute(json!({}))]});
        assert!(validate_structure(&blank).is_err());
        let options_on_text =
            json!({"attributes":[attribute(json!({"options":[{"id":B,"label":"B"}]}))]});
        assert!(validate_structure(&options_on_text).is_err());
        let mut list = choice("single");
        list["id"] = json!(A);
        list["key"] = json!("status");
        list["label"] = json!("Status");
        list["required"] = json!(false);
        assert!(validate_structure(&json!({"attributes":[list.clone()]})).is_ok());
        list["options"] = json!([]);
        assert!(validate_structure(&json!({"attributes":[list]})).is_err());
    }
}
