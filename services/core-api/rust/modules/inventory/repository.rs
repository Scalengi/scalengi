use super::{links, relations};
use crate::{
    domain::translations,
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
                          updated_at AS \"updatedAt\",restricted,links_only AS \"linksOnly\",\
                          scalengi_inventory_grant(org_id,id) AS access,\
                          EXISTS(SELECT 1 FROM inventory_sources s \
                          WHERE s.org_id=inventory_definitions.org_id \
                          AND s.inventory_id=inventory_definitions.id) AS fed \
                          FROM inventory_definitions \
                          WHERE org_id=$1 AND id=$2";
const OBJECT: &str = "SELECT id,inventory_id AS \"inventoryId\",values,translations,version,\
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
/// Whether the actor opens the inventory itself: its list, views and records to change.
/// In "links only" mode only administrators do; everyone else meets its objects where a
/// diagram or another object links to them (migration 015).
pub(crate) fn browsable(d: &Value) -> bool {
    d["linksOnly"] != true || d["access"] == "admin"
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
/// Attributes shown read-only on the page: what the feed brings, never the relations.
fn source_attributes(d: &Value) -> Result<Vec<String>> {
    if d["fed"] != true {
        return Ok(Vec::new());
    }
    relations::fields(d)?
        .iter()
        .map(|a| Ok(string(a, "key")?.to_owned()))
        .collect()
}
pub async fn definition(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Value> {
    let mut d = db::one(tx, DEFINITION, &[id(a.org), id(key)]).await?;
    let relations = relations::readable(tx, a, Some(key)).await?;
    relations::project(&mut d, &relations)?;
    d["editable"] = json!(may_edit(a, &d) && browsable(&d) && d["fed"] != true);
    Ok(d)
}
pub(crate) async fn list(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let rows = db::rows(
        tx,
        "SELECT id,name,description,icon,color,attributes,\
         attribute_groups AS \"attributeGroups\",version,created_at AS \"createdAt\",\
         updated_at AS \"updatedAt\",restricted,links_only AS \"linksOnly\",\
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
    let relations = relations::readable(tx, a, None).await?;
    let rows = rows
        .into_iter()
        .map(|mut d| {
            relations::project(&mut d, &relations)?;
            d["editable"] = json!(may_edit(a, &d) && browsable(&d) && d["fed"] != true);
            Ok(d)
        })
        .collect::<Result<Vec<Value>>>()?;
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
/// The type without its relations, once those the request names are known to be the stored
/// ones. An earlier client reads them among the attributes and sends them back; they
/// change on their own route.
fn without_relations(current: &Value, d: &Value) -> Result<Value> {
    let known = attributes(current)?;
    for sent in attributes(d)?.iter().filter(|a| a["type"] == "relation") {
        let same = known.iter().any(|stored| {
            [
                "id",
                "key",
                "label",
                "type",
                "required",
                "relationInventoryId",
                "relationCardinality",
            ]
            .iter()
            .all(|field| stored[*field] == sent[*field])
        });
        if !same {
            return Err(Error::new(409, "INVENTORY_RELATION_ROUTE"));
        }
    }
    let mut plain = d.clone();
    plain["attributes"] = Value::Array(relations::fields(d)?);
    Ok(plain)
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
    let d = &without_relations(&current, d)?;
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
    let known = !db::rows(tx, DEFINITION, &[id(a.org), id(key)])
        .await?
        .is_empty();
    let current = if known {
        Some(writable(tx, a, key).await?)
    } else {
        None
    };
    let created = d["attributes"].clone();
    // A new type may bring its relations; a known one only its own attributes.
    let d = &match &current {
        Some(current) => without_relations(current, d)?,
        None => {
            let mut plain = d.clone();
            plain["attributes"] = Value::Array(relations::fields(d)?);
            plain
        }
    };
    let current = current.map(|mut current| {
        let stored = relations::fields(&current)?;
        current["attributes"] = Value::Array(stored);
        Ok::<_, Error>(current)
    });
    let current = current.transpose()?;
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
    match &current {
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
    if let Some(current) = &current {
        check_version(current, v)?;
        relations::check_fields(tx, key, attributes(d)?).await?;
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
            validate_values(d, &item["values"])?;
        }
        // An attribute that is no longer a text leaves its translations behind.
        let kept = attributes(d)?
            .iter()
            .filter_map(|attribute| attribute["key"].as_str())
            .filter(|key| translatable(d, key))
            .map(str::to_owned)
            .collect();
        db::execute(
            tx,
            "UPDATE inventory_objects o \
             SET translations=(SELECT coalesce(jsonb_object_agg(l.key,l.value-gone.keys),\
             '{}'::jsonb) FROM jsonb_each(o.translations) l),\
             version=version+1,updated_at=clock_timestamp() \
             FROM (SELECT x.id,array_agg(DISTINCT f.key) AS keys FROM inventory_objects x \
             CROSS JOIN LATERAL jsonb_each(x.translations) l \
             CROSS JOIN LATERAL jsonb_object_keys(l.value) f(key) \
             WHERE x.org_id=$1 AND x.inventory_id=$2 AND NOT f.key=ANY($3) \
             GROUP BY x.id) gone \
             WHERE o.org_id=$1 AND o.id=gone.id",
            &[id(a.org), id(key), Param::Texts(kept)],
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
        for attribute in created.as_array().into_iter().flatten() {
            if attribute["type"] == "relation" {
                relations::insert(tx, a, &relations::from_attribute(&d["id"], attribute)).await?;
            }
        }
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
    // The relations that start from the type go with it (cascade); the database refuses it
    // while it holds objects or another type has a relation to it.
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
/// A date written `YYYY-MM-DD` or `DD/MM/YYYY`, as `YYYY-MM-DD`. `03/04/2026` is 3 April
/// for some and 4 March for others: a day that could also be the month is refused.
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
    let clear = *day > 12 || day == month;
    (*year >= 1000 && clear && valid_date(&date)).then_some(date)
}
/// A number written `12000`, `12.5` or `12,5`. What a number would not give back is refused:
/// a separator that may group thousands (`12,000`, `1.234`), the zeros a code starts with
/// (`00042`), a sign or an exponent (`+33`, `1e3`), and more digits than a page shows exactly.
fn to_number(value: &str) -> Option<Value> {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (whole, decimals) = match unsigned.split_once(['.', ',']) {
        Some((whole, decimals)) => (whole, Some(decimals)),
        None => (unsigned, None),
    };
    if !digits(whole)
        || !decimals.is_none_or(digits)
        || (whole.len() > 1 && whole.starts_with('0'))
        || whole.len() + decimals.map_or(0, str::len) > 15
    {
        return None;
    }
    let Some(decimals) = decimals else {
        return value.parse::<i64>().ok().map(Value::from);
    };
    // Thousands come after one to three digits; `0,125` and `1234,567` cannot be read so.
    if decimals.len() == 3 && whole != "0" && whole.len() <= 3 {
        return None;
    }
    let number = value.replace(',', ".").parse::<f64>().ok()?;
    serde_json::Number::from_f64(number).map(Value::Number)
}
/// The one option a text names, by id or by label, case ignored. Two options may share a
/// label: neither is then chosen.
fn to_option(options: &[Value], text: &str) -> Option<Value> {
    let text = text.trim();
    if let Some(option) = options.iter().find(|o| o["id"] == text) {
        return Some(option["id"].clone());
    }
    let mut named = options.iter().filter(|o| {
        o["label"]
            .as_str()
            .is_some_and(|l| l.trim().to_lowercase() == text.to_lowercase())
    });
    let option = named.next()?;
    named.next().is_none().then(|| option["id"].clone())
}
/// A stored value under the attribute's new type, or None when it cannot be kept or when
/// its meaning would change: the object is then named, and nothing is saved.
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
            "number" => to_number(text),
            "boolean" => match text.to_lowercase().as_str() {
                "true" | "oui" | "yes" | "sí" | "si" | "1" => Some(json!(true)),
                "false" | "non" | "no" | "0" => Some(json!(false)),
                _ => None,
            },
            "choice" => {
                let options = new["options"].as_array()?;
                if new["choiceCardinality"] == "multiple" {
                    let mut ids: Vec<Value> = Vec::new();
                    for part in text.split([',', ';']).filter(|p| !p.trim().is_empty()) {
                        let found = to_option(options, part)?;
                        if !ids.contains(&found) {
                            ids.push(found);
                        }
                    }
                    (!ids.is_empty()).then_some(Value::Array(ids))
                } else {
                    to_option(options, text)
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
/// The values of the attributes alone; `links` checks the relations.
pub(crate) fn validate_values(d: &Value, v: &Value) -> Result<()> {
    let values = v.as_object().ok_or_else(Error::invalid)?;
    let attrs = attributes(d)?;
    if values.len() > relations::FIELD_LIMIT
        || values
            .keys()
            .any(|key| !attrs.iter().any(|attr| attr["key"] == key.as_str()))
    {
        return Err(Error::invalid());
    }
    for attr in attrs {
        if attr["type"] == "relation" {
            continue;
        }
        let value = &v[string(attr, "key")?];
        if empty_value(value) {
            if attr["required"] == true {
                return Err(Error::new(400, "INVENTORY_VALUE_INVALID"));
            }
            continue;
        }
        let valid = match string(attr, "type")? {
            "text" | "long_text" => value.is_string(),
            "number" => value.is_number(),
            "boolean" => value.is_boolean(),
            "date" => value.as_str().is_some_and(valid_date),
            "url" => value.as_str().is_some_and(valid_url),
            "choice" => valid_choice(attr, value),
            _ => false,
        };
        if !valid {
            return Err(Error::new(400, "INVENTORY_VALUE_INVALID"));
        }
    }
    Ok(())
}
/// The values an object stores itself: its links live in `inventory_relations`.
fn own_values(d: &Value, v: &Value) -> Result<Value> {
    let mut own = v.clone();
    let values = own.as_object_mut().ok_or_else(Error::invalid)?;
    for attr in attributes(d)?.iter().filter(|a| a["type"] == "relation") {
        values.remove(string(attr, "key")?);
    }
    Ok(own)
}
fn strip(item: &mut Value, hidden: &[String]) {
    if let Some(values) = item["values"].as_object_mut() {
        for key in hidden {
            values.remove(key);
        }
    }
}
/// What an answer says of the translations of an object: those offered, or nothing while
/// the option is off. Its values stay the reference: the page picks the language, so that
/// saving a form never writes a translation over the reference.
fn shown(a: &Actor, item: &mut Value) {
    let Some(fields) = item.as_object_mut() else {
        return;
    };
    let stored = fields.remove("translations").unwrap_or(Value::Null);
    if let Some(content) = &a.content {
        fields.insert(
            "translations".into(),
            translations::offered(content, &stored),
        );
    }
}
/// Whether an attribute holds a text to translate.
fn translatable(d: &Value, key: &str) -> bool {
    d["attributes"].as_array().is_some_and(|attributes| {
        attributes
            .iter()
            .any(|a| a["key"] == key && matches!(a["type"].as_str(), Some("text" | "long_text")))
    })
}
/// The translations to store with an object, or `None` when the request says nothing.
fn translated(a: &Actor, d: &Value, stored: &Value, v: &Value) -> Result<Option<Value>> {
    let Some(sent) = v.get("translations").filter(|sent| !sent.is_null()) else {
        return Ok(None);
    };
    match &a.content {
        Some(content) => Ok(Some(translations::merge(content, stored, sent, |key| {
            translatable(d, key)
        })?)),
        None if sent.as_object().is_some_and(serde_json::Map::is_empty) => Ok(None),
        None => Err(Error::new(409, "CONTENT_LANGUAGES_OFF")),
    }
}
pub async fn object(tx: &mut Tx, a: &Actor, inventory: Uuid, key: Uuid) -> Result<Value> {
    definition(tx, a, inventory).await?;
    let mut item = db::one(tx, OBJECT, &[id(a.org), id(inventory), id(key)]).await?;
    links::attach(tx, a, std::slice::from_mut(&mut item)).await?;
    shown(a, &mut item);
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
    let mut existing = db::rows(tx, OBJECT, &[id(a.org), id(inventory), id(key)]).await?;
    links::attach(tx, a, &mut existing).await?;
    // Links into a type the editor cannot see are neither shown nor touched.
    validate_values(&d, &v["values"])?;
    let own = own_values(&d, &v["values"])?;
    let none = json!({});
    let stored = existing.first().map_or(&none, |item| &item["translations"]);
    let texts = translated(a, &d, stored, v)?;
    let languages = texts
        .as_ref()
        .map(|texts| translations::changed(stored, texts).join(", "))
        .unwrap_or_default();
    let texts = json(texts.as_ref().unwrap_or(stored));
    if let Some(current) = existing.first() {
        check_version(current, v)?;
        db::execute(
            tx,
            "UPDATE inventory_objects \
             SET values=$4,translations=$5,version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND inventory_id=$2 AND id=$3",
            &[id(a.org), id(inventory), id(key), json(&own), texts],
        )
        .await?;
    } else {
        if !v["expectedVersion"].is_null() {
            return Err(conflict());
        }
        capacity(tx, a, 0, 1).await?;
        db::execute(
            tx,
            "INSERT INTO inventory_objects(org_id,inventory_id,id,values,translations) \
             VALUES($1,$2,$3,$4,$5)",
            &[id(a.org), id(inventory), id(key), json(&own), texts],
        )
        .await?;
    }
    let nothing = json!({});
    let kept = existing.first().map_or(&nothing, |item| &item["values"]);
    let (changed, known) = links::save(tx, a, inventory, key, v, kept).await?;
    let mut details = json!({"inventory":d["name"]});
    if !languages.is_empty() {
        details["translations"] = json!(languages);
    }
    links::describe(tx, a, &known, &changed, key, &mut details).await?;
    auth::audit_detail(
        tx,
        a,
        "inventory.object.saved",
        key,
        v["values"]["name"].as_str(),
        details,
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
    // The links it holds go with it (cascade), hidden ones included.
    links::release(tx, a, key).await?;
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
    // `values` is what the caller reads, translated where it is, for the filters and the sort;
    // the answer carries `reference`, the stored texts. A search looks into every language.
    // Server-side filters and sort; absent from the plain search query, which keeps its order.
    let filters = super::list_query::filters(&d, q, &mut params)?;
    let sql = "SELECT id,inventory_id AS \"inventoryId\",reference AS values,\
               translations,version,created_at AS \"createdAt\",updated_at AS \"updatedAt\",\
               (SELECT jsonb_build_object('key',s.source_key,'missing',s.missing) \
               FROM inventory_source_objects s \
               WHERE s.org_id=$1 AND s.object_id=o.id) AS source \
               FROM (SELECT org_id,id,inventory_id,values || COALESCE($5::jsonb->id::text,\
               '{}'::jsonb) AS reference,values \
               || COALESCE(translations->current_setting('app.content_locale',true),'{}'::jsonb) \
               || COALESCE($5::jsonb->id::text,'{}'::jsonb) AS values,translations,version,created_at,updated_at FROM inventory_objects \
               WHERE org_id=$1 AND inventory_id=$2) o \
               WHERE ($3='' OR EXISTS(SELECT 1 FROM jsonb_each_text(o.reference) f \
               WHERE f.key=ANY($4) AND strpos(lower(f.value),lower($3))>0) \
               OR strpos(lower(scalengi_translations_text(o.translations,$4)),lower($3))>0)";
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
    let mut rows = rows;
    let titles = links::attach(tx, a, &mut rows).await?;
    for row in &mut rows {
        shown(a, row);
    }
    Ok(
        json!({"inventory":d,"items":rows,"titles":titles,"total":total["total"],"page":page,"limit":limit,"sourceAttributes":source_attributes(&d)?}),
    )
}
pub(crate) async fn export(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let mut definitions = list(tx, a).await?["inventories"]
        .as_array()
        .ok_or_else(Error::internal)?
        .clone();
    // An inventory the reader may not open does not leave in a file either.
    definitions.retain(browsable);
    let exported = definitions
        .iter()
        .map(|d| uuid(&d["id"]))
        .collect::<Result<HashSet<_>>>()?;
    let (relations, left): (Vec<_>, Vec<_>) = relations::readable(tx, a, None)
        .await?
        .into_iter()
        .partition(|r| exported.contains(&r.source) && exported.contains(&r.target));
    // The portable format carries the structure, not who may see it.
    for d in &mut definitions {
        d["attributes"] = Value::Array(relations::fields(d)?);
        let d = d.as_object_mut().ok_or_else(Error::internal)?;
        for key in [
            "version",
            "restricted",
            "linksOnly",
            "access",
            "fed",
            "editable",
        ] {
            d.remove(key);
        }
    }
    let mut rows = db::rows(
        tx,
        "SELECT id,inventory_id AS \"inventoryId\",values,\
         CASE WHEN translations<>'{}'::jsonb THEN translations END AS translations,\
         created_at AS \"createdAt\",updated_at AS \"updatedAt\" \
         FROM inventory_objects \
         WHERE org_id=$1 \
         ORDER BY id \
         LIMIT 10000",
        &[id(a.org)],
    )
    .await?;
    rows.retain(|row| uuid(&row["inventoryId"]).is_ok_and(|key| exported.contains(&key)));
    links::attach(tx, a, &mut rows).await?;
    // No identifier of an object of an inventory that is not in the file.
    for row in &mut rows {
        let keys: Vec<String> = left
            .iter()
            .filter(|r| row["inventoryId"] == r.value["sourceTypeId"])
            .map(|r| r.key.clone())
            .collect();
        strip(row, &keys);
        // Every language stored, whatever the option: the file loses nothing.
        if row["translations"].is_null() {
            row.as_object_mut().map(|row| row.remove("translations"));
        }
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
        json!({"format":"json","types":definitions.len(),"relations":relations.len(),"objects":rows.len()}),
    )
    .await?;
    Ok(
        json!({"schemaVersion":2,"id":a.org,"name":org["name"],"createdAt":org["date"],"updatedAt":org["date"],"inventories":definitions,"items":rows,"layers":layers,"relations":relations::portable(&relations)}),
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
                json(&Value::Array(relations::fields(d)?)),
                text(string(d, "createdAt")?),
                text(string(d, "updatedAt")?),
                json(&attribute_groups(d)),
            ],
        )
        .await?;
    }
    // An earlier file carries its relations among the attributes, one text each. Two of its
    // types could then share an attribute identifier, which now names one relation.
    let mut incoming = r["relations"].as_array().cloned().unwrap_or_default();
    for d in &defs {
        for attribute in attributes(d)?.iter().filter(|a| a["type"] == "relation") {
            let mut relation = relations::from_attribute(&d["id"], attribute);
            if incoming.iter().any(|other| other["id"] == relation["id"]) {
                relation["id"] = json!(Uuid::new_v4());
            }
            incoming.push(relation);
        }
    }
    for relation in &incoming {
        relations::insert(tx, a, relation).await?;
    }
    let known = relations::readable(tx, a, None).await?;
    // Every target inventory must be writable by the actor, like a single
    // object save; `metamodel.manage` alone opens neither a restricted inventory nor a
    // "links only" one.
    let mut targets = HashSet::new();
    for item in items {
        let target = uuid(&item["inventoryId"])?;
        if targets.insert(target) && !browsable(&writable(tx, a, target).await?) {
            return Err(Error::new(403, "FORBIDDEN"));
        }
    }
    seen.clear();
    let mut types = std::collections::HashMap::new();
    for key in &targets {
        types.insert(*key, definition(tx, a, *key).await?);
    }
    let mut held = Vec::new();
    // A file may hold any language Scalengi has: the organization offers the ones it chose.
    let imported = translations::Content {
        languages: crate::config::LOCALES.map(str::to_owned).to_vec(),
        locale: None,
    };
    for item in items {
        let key = uuid(&item["id"])?;
        let inventory = uuid(&item["inventoryId"])?;
        let mut values = item["values"].clone();
        let d = types.get(&inventory).ok_or_else(Error::internal)?;
        validate_values(d, &values)?;
        let texts = match item.get("translations").filter(|texts| !texts.is_null()) {
            Some(texts) => {
                translations::merge(&imported, &json!({}), texts, |key| translatable(d, key))?
            }
            None => json!({}),
        };
        held.extend(links::detach(&known, inventory, key, &mut values)?);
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
             updated_at,translations) \
             VALUES($1,$2,$3,$4,$5::text::timestamptz,$6::text::timestamptz,$7)",
            &[
                id(a.org),
                id(inventory),
                id(key),
                json(&values),
                text(string(item, "createdAt")?),
                text(string(item, "updatedAt")?),
                json(&texts),
            ],
        )
        .await?;
    }
    links::insert(tx, a, &held).await?;
    let concerned: Vec<_> = known
        .iter()
        .filter(|r| targets.contains(&r.source))
        .collect();
    relations::verify(tx, a, &concerned).await?;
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
        assert_eq!(to_date("25/12/2026").as_deref(), Some("2026-12-25"));
        assert_eq!(to_date("4/04/2026").as_deref(), Some("2026-04-04"));
        // Two readings, in two countries.
        assert_eq!(to_date("03/04/2026"), None);
        assert_eq!(to_date("5/12/2026"), None);
        assert_eq!(to_date("31/02/2026"), None);
        assert_eq!(to_date("12/2026"), None);
        assert_eq!(to_date("demain"), None);
    }

    #[test]
    fn numbers_convert_only_when_nothing_is_lost() {
        let number = |text: &str| {
            convert_value(
                &json!({"type":"text"}),
                &json!({"type":"number"}),
                &json!(text),
            )
        };
        for (text, expected) in [
            ("0", json!(0)),
            ("12000", json!(12000)),
            ("-7", json!(-7)),
            (" 42 ", json!(42)),
            ("12.5", json!(12.5)),
            ("12,50", json!(12.5)),
            ("0,125", json!(0.125)),
            ("1234,567", json!(1234.567)),
            ("73282932000074", json!(73_282_932_000_074_i64)),
        ] {
            assert_eq!(number(text), Some(expected), "{text}");
        }
        for text in [
            "12,000",
            "1,234",
            "12.000",
            "-1.234",
            "1,234,567",
            "1.234,56",
            "12 000",
            "00042",
            "-007",
            "+33612345678",
            "1e3",
            "90071992547409931",
            "0.1234567890123456",
            "12,",
            "-",
            "NaN",
            "inf",
        ] {
            assert_eq!(number(text), None, "{text}");
        }
    }

    #[test]
    fn a_label_two_options_share_names_none() {
        let text = json!({"type":"text"});
        let mut twice = choice("multiple");
        twice["options"][1]["label"] = json!("a");
        assert_eq!(convert_value(&text, &twice, &json!("A")), None);
        assert_eq!(convert_value(&text, &twice, &json!(B)), Some(json!([B])));
        assert_eq!(
            convert_value(&text, &choice("multiple"), &json!(" ; ")),
            None
        );
    }

    #[test]
    fn values_follow_a_change_of_type() {
        let text = json!({"type":"text"});
        let typed = |kind: &str| json!({"type":kind});
        assert_eq!(
            convert_value(&text, &typed("date"), &json!(" 25/12/2026 ")),
            Some(json!("2026-12-25"))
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
