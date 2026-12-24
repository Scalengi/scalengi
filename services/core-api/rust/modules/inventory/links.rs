//! Links between inventory objects (ADR 0055). One link is stored once, from its source to
//! its target; the opposite direction is a way of reading it. Changes are "add this" and
//! "remove that", so two people working from each side never overwrite one another. Every
//! write holds the exclusive organization lock.
use super::public::{browsable, definition, may_edit};
use super::relations::{Relation, readable};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Statement, Tx, id, json},
    modules::authorization::public::{self as auth, Actor, uuid},
    protocol::string,
};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// Links listed per relation and direction; the total says when there are more.
const LISTED: i64 = 1000;

/// An object's name: its `title` attribute, or else its first attribute (`o`, `d`), in the
/// language of the request when it is translated.
const TITLE: &str = "left(coalesce(nullif(scalengi_translated(o.translations,coalesce((SELECT attr->>'key' \
                     FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
                     LIMIT 1),d.attributes->0->>'key'),\
                     o.values->>coalesce((SELECT attr->>'key' \
                     FROM jsonb_array_elements(d.attributes) attr WHERE attr->>'key'='title' \
                     LIMIT 1),d.attributes->0->>'key')),''),o.id::text),500)";

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct Link {
    pub relation: Uuid,
    pub source: Uuid,
    pub target: Uuid,
}
impl Link {
    /// The link one object holds towards another, as it is stored. A relation that reads the
    /// same both ways keeps one order for its pair.
    fn new(relation: &Relation, from: Uuid, to: Uuid, reverse: bool) -> Self {
        let swap = if relation.symmetric {
            from > to
        } else {
            reverse
        };
        let (source, target) = if swap { (to, from) } else { (from, to) };
        Self {
            relation: relation.id,
            source,
            target,
        }
    }
    fn read(row: &Value) -> Result<Self> {
        Ok(Self {
            relation: uuid(&row["relation"])?,
            source: uuid(&row["source"])?,
            target: uuid(&row["target"])?,
        })
    }
}
fn batch(links: &[Link]) -> Param {
    json(&Value::Array(
        links
            .iter()
            .map(|l| json!({"relation":l.relation,"source":l.source,"target":l.target}))
            .collect(),
    ))
}

/// Names of the objects among `ids` the actor may read, in alphabetical order.
pub(super) async fn titles(
    tx: &mut Tx,
    a: &Actor,
    ids: Vec<Uuid>,
    limit: Option<i64>,
) -> Result<Vec<Value>> {
    db::rows(
        tx,
        Statement::new("SELECT o.id,")
            .push(TITLE)
            .push(
                " AS name FROM inventory_objects o \
                 JOIN inventory_definitions d ON d.org_id=o.org_id AND d.id=o.inventory_id \
                 WHERE o.org_id=$1 AND o.id=ANY($2) \
                 ORDER BY lower(",
            )
            .push(TITLE)
            .push("),o.id LIMIT $3"),
        &[
            id(a.org),
            Param::Ids(ids),
            Param::Int(limit.unwrap_or(100_000)),
        ],
    )
    .await
}

/// Puts the links of each object back in its values, under the key of the relation: one
/// identifier for a relation that takes a single target, a list otherwise. Returns the
/// names of the linked objects, by identifier.
pub(super) async fn attach(
    tx: &mut Tx,
    a: &Actor,
    items: &mut [Value],
) -> Result<Map<String, Value>> {
    let ids = items
        .iter()
        .map(|item| uuid(&item["id"]))
        .collect::<Result<Vec<_>>>()?;
    let mut names = Map::new();
    if ids.is_empty() {
        return Ok(names);
    }
    // Three plain reads rather than one join: right after a large import, the statistics do
    // not know the new rows yet and the join could outlast the statement timeout.
    let relations: HashMap<Uuid, Relation> = readable(tx, a, None)
        .await?
        .into_iter()
        .map(|relation| (relation.id, relation))
        .collect();
    let symmetric = relations
        .values()
        .filter(|relation| relation.symmetric)
        .map(|relation| relation.id)
        .collect();
    let rows = db::rows(
        tx,
        "SELECT source_id AS holder,attribute_id AS relation,target_id AS other \
         FROM inventory_relations WHERE org_id=$1 AND source_id=ANY($2) \
         UNION ALL SELECT target_id,attribute_id,source_id \
         FROM inventory_relations \
         WHERE org_id=$1 AND attribute_id=ANY($3) AND target_id=ANY($2)",
        &[id(a.org), Param::Ids(ids), Param::Ids(symmetric)],
    )
    .await?;
    let mut holders: HashMap<Uuid, Vec<(String, &Relation)>> = HashMap::new();
    for row in &rows {
        if let Some(relation) = relations.get(&uuid(&row["relation"])?) {
            holders
                .entry(uuid(&row["other"])?)
                .or_default()
                .push((string(row, "holder")?.to_owned(), relation));
        }
    }
    let mut held: HashMap<String, Map<String, Value>> = HashMap::new();
    // In alphabetical order, so each list below is too.
    for object in titles(tx, a, holders.keys().copied().collect(), None).await? {
        let other = object["id"].clone();
        for (holder, relation) in holders.remove(&uuid(&other)?).unwrap_or_default() {
            let values = held.entry(holder).or_default();
            if !relation.targets {
                values.insert(relation.key.clone(), other.clone());
            } else if let Some(list) = values
                .entry(&relation.key)
                .or_insert_with(|| json!([]))
                .as_array_mut()
            {
                list.push(other.clone());
            }
        }
        names.insert(string(&object, "id")?.to_owned(), object["name"].clone());
    }
    for item in items {
        if let Some(links) = held.remove(string(item, "id")?)
            && let Some(values) = item["values"].as_object_mut()
        {
            values.extend(links);
        }
    }
    Ok(names)
}

/// The relations of a type seen from it, in both directions, with the links of one of its
/// objects when there is one. A relation to an unreadable type is absent.
pub(crate) async fn object_links(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    object: Option<Uuid>,
) -> Result<Value> {
    let own = definition(tx, a, inventory).await?;
    if let Some(object) = object {
        super::public::object(tx, a, inventory, object).await?;
    }
    let relations = readable(tx, a, None).await?;
    let mut types: HashMap<Uuid, Value> = HashMap::from([(inventory, own)]);
    let mut groups = Vec::new();
    for reverse in [false, true] {
        for relation in &relations {
            let (here, there) = if reverse {
                (relation.target, relation.source)
            } else {
                (relation.source, relation.target)
            };
            // The opposite of "is connected to" is itself: one group holds both.
            if here != inventory || (reverse && relation.symmetric) {
                continue;
            }
            for key in [there, relation.source] {
                if let std::collections::hash_map::Entry::Vacant(entry) = types.entry(key) {
                    entry.insert(definition(tx, a, key).await?);
                }
            }
            let source = &types[&relation.source];
            let v = &relation.value;
            let links = match object {
                Some(object) => linked(tx, a, relation, object, reverse).await?,
                None => Vec::new(),
            };
            let total = links.first().map_or(json!(0), |link| link["total"].clone());
            groups.push(json!({
                "relationId": relation.id,
                "direction": if relation.symmetric { "both" } else if reverse { "reverse" } else { "forward" },
                "label": if reverse { &v["reverseLabel"] } else { &v["forwardLabel"] },
                "forwardLabel": v["forwardLabel"],
                "description": v["description"],
                "typeId": there,
                "typeName": types[&there]["name"],
                "multiple": if reverse { relation.sources } else { relation.targets },
                "required": if reverse { &v["sourceRequired"] } else { &v["targetRequired"] },
                "editable": may_edit(a, source) && browsable(source),
                "total": total,
                "links": links.iter().map(|l| json!({"id":l["id"],"name":l["name"]})).collect::<Vec<_>>(),
            }));
        }
    }
    Ok(json!({ "groups": groups }))
}

async fn linked(
    tx: &mut Tx,
    a: &Actor,
    relation: &Relation,
    object: Uuid,
    reverse: bool,
) -> Result<Vec<Value>> {
    let forward = " SELECT r.target_id AS other FROM inventory_relations r \
                   WHERE r.org_id=$1 AND r.attribute_id=$2 AND r.source_id=$3 ";
    let backward = " SELECT r.source_id AS other FROM inventory_relations r \
                    WHERE r.org_id=$1 AND r.attribute_id=$2 AND r.target_id=$3 ";
    let mut sql = Statement::new("SELECT o.id,")
        .push(TITLE)
        .push(" AS name,count(*) OVER () AS total FROM (")
        .push(if reverse { backward } else { forward });
    if relation.symmetric {
        sql = sql.push("UNION").push(backward);
    }
    db::rows(
        tx,
        sql.push(
            ") e JOIN inventory_objects o ON o.org_id=$1 AND o.id=e.other \
             JOIN inventory_definitions d ON d.org_id=o.org_id AND d.id=o.inventory_id \
             ORDER BY lower(",
        )
        .push(TITLE)
        .push("),o.id LIMIT $4"),
        &[id(a.org), id(relation.id), id(object), Param::Int(LISTED)],
    )
    .await
}

/// Identifiers a relation value holds, checked against how many targets it takes.
pub(super) fn targets(relation: &Relation, value: &Value) -> Result<Vec<Uuid>> {
    let ids = match value {
        Value::Null => vec![],
        Value::String(s) if s.is_empty() => vec![],
        Value::String(s) => vec![Uuid::parse_str(s).map_err(|_| Error::invalid())?],
        Value::Array(list) => list.iter().map(uuid).collect::<Result<Vec<_>>>()?,
        _ => return Err(Error::invalid()),
    };
    if (!relation.targets && value.is_array())
        || (relation.targets && value.is_string())
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err(Error::new(400, "INVENTORY_RELATION_INVALID"));
    }
    Ok(ids)
}

/// Stores links whose two objects exist and are readable; one already there stays as it is.
/// Returns those that were added.
pub(super) async fn insert(tx: &mut Tx, a: &Actor, links: &[Link]) -> Result<Vec<Link>> {
    if links.is_empty() {
        return Ok(Vec::new());
    }
    let links: Vec<Link> = links
        .iter()
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let found = db::one(
        tx,
        "SELECT count(*) AS links FROM jsonb_array_elements($2) x \
         JOIN inventory_relation_types t ON t.org_id=$1 AND t.attribute_id=(x->>'relation')::uuid \
         JOIN inventory_objects s ON s.org_id=$1 AND s.inventory_id=t.inventory_id \
         AND s.id=(x->>'source')::uuid \
         JOIN inventory_objects o ON o.org_id=$1 AND o.inventory_id=t.target_inventory_id \
         AND o.id=(x->>'target')::uuid \
         WHERE s.id<>o.id",
        &[id(a.org), batch(&links)],
    )
    .await?;
    if found["links"].as_u64() != Some(links.len() as u64) {
        return Err(Error::new(400, "INVENTORY_RELATION_INVALID"));
    }
    db::rows(
        tx,
        "INSERT INTO inventory_relations(org_id,inventory_id,source_id,attribute_id,\
         target_inventory_id,target_id) \
         SELECT $1,t.inventory_id,(x->>'source')::uuid,t.attribute_id,t.target_inventory_id,\
         (x->>'target')::uuid \
         FROM jsonb_array_elements($2) x \
         JOIN inventory_relation_types t ON t.org_id=$1 AND t.attribute_id=(x->>'relation')::uuid \
         WHERE NOT (t.is_symmetric AND EXISTS(SELECT 1 FROM inventory_relations r \
         WHERE r.org_id=$1 AND r.attribute_id=t.attribute_id \
         AND r.source_id=(x->>'target')::uuid AND r.target_id=(x->>'source')::uuid)) \
         ON CONFLICT DO NOTHING \
         RETURNING attribute_id AS relation,source_id AS source,target_id AS target",
        &[id(a.org), batch(&links)],
    )
    .await?
    .iter()
    .map(Link::read)
    .collect()
}

/// Removes links and returns those that existed.
async fn remove(tx: &mut Tx, a: &Actor, links: &[Link]) -> Result<Vec<Link>> {
    if links.is_empty() {
        return Ok(Vec::new());
    }
    db::rows(
        tx,
        "DELETE FROM inventory_relations r \
         USING jsonb_array_elements($2) x,inventory_relation_types t \
         WHERE r.org_id=$1 AND t.org_id=$1 AND t.attribute_id=r.attribute_id \
         AND r.attribute_id=(x->>'relation')::uuid \
         AND ((r.source_id=(x->>'source')::uuid AND r.target_id=(x->>'target')::uuid) \
         OR (t.is_symmetric AND r.source_id=(x->>'target')::uuid \
         AND r.target_id=(x->>'source')::uuid)) \
         RETURNING r.attribute_id AS relation,r.source_id AS source,r.target_id AS target",
        &[id(a.org), batch(links)],
    )
    .await?
    .iter()
    .map(Link::read)
    .collect()
}

/// Whether one of `objects` holds more than one link of the relation on that side.
async fn crowded(
    tx: &mut Tx,
    a: &Actor,
    relation: &Relation,
    objects: Vec<Uuid>,
    targets: bool,
) -> Result<bool> {
    // A symmetric relation counts the links of both sides together.
    let rows = db::rows(
        tx,
        "SELECT e.holder FROM (SELECT source_id AS holder FROM inventory_relations \
         WHERE org_id=$1 AND attribute_id=$2 AND source_id=ANY($3) AND $4 \
         UNION ALL SELECT target_id FROM inventory_relations \
         WHERE org_id=$1 AND attribute_id=$2 AND target_id=ANY($3) AND $5) e \
         GROUP BY e.holder HAVING count(*)>1 LIMIT 1",
        &[
            id(a.org),
            id(relation.id),
            Param::Ids(objects),
            Param::Bool(targets || relation.symmetric),
            Param::Bool(!targets || relation.symmetric),
        ],
    )
    .await?;
    Ok(!rows.is_empty())
}

/// Whether `link` closes a loop: its target already leads back to its source.
async fn loops(tx: &mut Tx, a: &Actor, link: Link) -> Result<bool> {
    let row = db::one(
        tx,
        "SELECT EXISTS(WITH RECURSIVE walk(object) AS (SELECT $3::uuid \
         UNION SELECT r.target_id FROM inventory_relations r \
         JOIN walk ON r.source_id=walk.object WHERE r.org_id=$1 AND r.attribute_id=$2) \
         SELECT 1 FROM walk WHERE object=$4) AS found",
        &[
            id(a.org),
            id(link.relation),
            id(link.target),
            id(link.source),
        ],
    )
    .await?;
    Ok(row["found"] == true)
}

/// Objects among `objects` without any link of a relation they need.
async fn lacking(tx: &mut Tx, a: &Actor, relation: &Relation, objects: Vec<Uuid>) -> Result<bool> {
    let row = db::one(
        tx,
        "SELECT EXISTS(SELECT 1 FROM unnest($3::uuid[]) x(object) \
         WHERE NOT EXISTS(SELECT 1 FROM inventory_relations r WHERE r.org_id=$1 \
         AND r.attribute_id=$2 AND (r.source_id=x.object OR ($4 AND r.target_id=x.object)))) \
         AS found",
        &[
            id(a.org),
            id(relation.id),
            Param::Ids(objects),
            Param::Bool(relation.symmetric),
        ],
    )
    .await?;
    Ok(row["found"] == true)
}

pub(super) struct Changed {
    pub added: Vec<Link>,
    pub removed: Vec<Link>,
}
impl Changed {
    pub fn none(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty()
    }
}

/// Applies a change and checks the rules of the relations on what is left. The objects
/// whose links changed get a new version, except `saved`, which its own save counts.
async fn apply(
    tx: &mut Tx,
    a: &Actor,
    relations: &[Relation],
    adds: &[Link],
    removes: &[Link],
    saved: Option<Uuid>,
) -> Result<Changed> {
    let removed = remove(tx, a, removes).await?;
    let added = insert(tx, a, adds).await?;
    let mut touched = HashSet::new();
    for relation in relations {
        let of = |links: &[Link]| -> Vec<Link> {
            links
                .iter()
                .filter(|link| link.relation == relation.id)
                .copied()
                .collect()
        };
        let (added, removed) = (of(&added), of(&removed));
        // The side whose values show the link: both ends when it reads the same both ways.
        let holders = |links: &[Link]| -> Vec<Uuid> {
            links
                .iter()
                .flat_map(|l| [Some(l.source), relation.symmetric.then_some(l.target)])
                .flatten()
                .collect()
        };
        touched.extend(holders(&added));
        touched.extend(holders(&removed));
        if !added.is_empty() {
            let ends = added.iter().map(|l| l.target).collect();
            if (!relation.targets && crowded(tx, a, relation, holders(&added), true).await?)
                || (!relation.sources
                    && !relation.symmetric
                    && crowded(tx, a, relation, ends, false).await?)
            {
                return Err(Error::new(409, "INVENTORY_RELATION_FULL"));
            }
            if relation.acyclic {
                for link in &added {
                    if loops(tx, a, *link).await? {
                        return Err(Error::new(409, "INVENTORY_RELATION_LOOP"));
                    }
                }
            }
        }
        if relation.target_required
            && !removed.is_empty()
            && lacking(tx, a, relation, holders(&removed)).await?
        {
            return Err(Error::new(409, "INVENTORY_RELATION_REQUIRED"));
        }
    }
    touched.extend(saved);
    if let Some(saved) = saved {
        touched.remove(&saved);
    }
    if !touched.is_empty() {
        db::execute(
            tx,
            "UPDATE inventory_objects \
             SET version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND id=ANY($2)",
            &[id(a.org), Param::Ids(touched.into_iter().collect())],
        )
        .await?;
    }
    Ok(Changed { added, removed })
}

/// The links a request names, seen from `object`, once the right to change each one is
/// checked: writing the source type, reading the target type.
async fn requested(
    tx: &mut Tx,
    a: &Actor,
    relations: &[Relation],
    inventory: Uuid,
    object: Uuid,
    list: &Value,
) -> Result<Vec<Link>> {
    let mut links = Vec::new();
    let mut writable = HashSet::new();
    for item in list.as_array().into_iter().flatten() {
        let key = uuid(&item["relationId"])?;
        // Unknown or out of reach: the same answer.
        let relation = relations
            .iter()
            .find(|r| r.id == key)
            .ok_or_else(|| Error::new(400, "INVENTORY_RELATION_INVALID"))?;
        let reverse = item["direction"] == "reverse";
        let here = if reverse {
            relation.target
        } else {
            relation.source
        };
        if here != inventory || (item["direction"] == "both") != relation.symmetric {
            return Err(Error::new(400, "INVENTORY_RELATION_INVALID"));
        }
        if writable.insert(relation.source) {
            let source = definition(tx, a, relation.source).await?;
            if !may_edit(a, &source) || !browsable(&source) {
                return Err(Error::new(403, "FORBIDDEN"));
            }
        }
        links.push(Link::new(
            relation,
            object,
            uuid(&item["objectId"])?,
            reverse,
        ));
    }
    Ok(links)
}

/// Sets the links an object holds from its values, applies the changes asked beside them
/// (`links`, either direction), then checks the links the object must have.
pub(super) async fn save(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    object: Uuid,
    v: &Value,
    kept: &Value,
) -> Result<(Changed, Vec<Relation>)> {
    let relations = readable(tx, a, None).await?;
    let mut adds = Vec::new();
    let mut removes = Vec::new();
    for relation in relations.iter().filter(|r| r.source == inventory) {
        let wanted = targets(relation, &v["values"][&relation.key])?;
        let stored = targets(relation, &kept[&relation.key])?;
        let link = |other: &Uuid| Link::new(relation, object, *other, false);
        adds.extend(wanted.iter().filter(|o| !stored.contains(o)).map(link));
        removes.extend(stored.iter().filter(|o| !wanted.contains(o)).map(link));
    }
    let asked = requested(tx, a, &relations, inventory, object, &v["links"]["add"]).await?;
    let dropped = requested(tx, a, &relations, inventory, object, &v["links"]["remove"]).await?;
    // What is asked beside the values wins over them.
    adds.retain(|link| !dropped.contains(link));
    removes.retain(|link| !asked.contains(link));
    adds.extend(asked);
    removes.extend(dropped);
    let changed = apply(tx, a, &relations, &adds, &removes, Some(object)).await?;
    for relation in relations
        .iter()
        .filter(|r| r.source == inventory && r.target_required)
    {
        if lacking(tx, a, relation, vec![object]).await? {
            return Err(Error::new(400, "INVENTORY_VALUE_INVALID"));
        }
    }
    Ok((changed, relations))
}

/// Adds and removes links of one object, from either side, all or nothing. The object
/// itself does not need to be editable: the source of each link does.
pub(crate) async fn change_links(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    object: Uuid,
    v: &Value,
) -> Result<Value> {
    super::public::object(tx, a, inventory, object).await?;
    let relations = readable(tx, a, None).await?;
    let adds = requested(tx, a, &relations, inventory, object, &v["add"]).await?;
    let removes = requested(tx, a, &relations, inventory, object, &v["remove"]).await?;
    let changed = apply(tx, a, &relations, &adds, &removes, None).await?;
    if changed.none() {
        auth::audit_unchanged(tx).await?;
    } else {
        let own = titles(tx, a, vec![object], Some(1)).await?;
        let mut details = json!({"inventory":definition(tx, a, inventory).await?["name"]});
        describe(tx, a, &relations, &changed, object, &mut details).await?;
        auth::audit_detail(
            tx,
            a,
            "inventory.object.links.saved",
            object,
            own.first().and_then(|o| o["name"].as_str()),
            details,
        )
        .await?;
    }
    object_links(tx, a, inventory, Some(object)).await
}

/// What changed, in words, for the audit trail: "uses PostgreSQL", ten at most per list.
pub(super) async fn describe(
    tx: &mut Tx,
    a: &Actor,
    relations: &[Relation],
    changed: &Changed,
    object: Uuid,
    details: &mut Value,
) -> Result<()> {
    for (field, links) in [
        ("linksAdded", &changed.added),
        ("linksRemoved", &changed.removed),
    ] {
        if links.is_empty() {
            continue;
        }
        let other = |link: &Link| {
            if link.source == object {
                link.target
            } else {
                link.source
            }
        };
        let names: HashMap<String, String> =
            titles(tx, a, links.iter().take(10).map(other).collect(), None)
                .await?
                .into_iter()
                .filter_map(|o| {
                    Some((o["id"].as_str()?.to_owned(), o["name"].as_str()?.to_owned()))
                })
                .collect();
        let mut words: Vec<String> = links
            .iter()
            .take(10)
            .map(|link| {
                let label = relations
                    .iter()
                    .find(|r| r.id == link.relation)
                    .map(|r| {
                        let forward = r.value["forwardLabel"].as_str().unwrap_or("");
                        if link.source == object || r.symmetric {
                            forward.to_owned()
                        } else {
                            r.value["reverseLabel"]
                                .as_str()
                                .map_or_else(|| format!("← {forward}"), str::to_owned)
                        }
                    })
                    .unwrap_or_default();
                let name = names
                    .get(&other(link).to_string())
                    .map_or("", String::as_str);
                format!("{label} {name}").chars().take(120).collect()
            })
            .collect();
        words.sort();
        if links.len() > words.len() {
            words.push(format!("+{}", links.len() - words.len()));
        }
        details[field] = json!(words.join(", "));
    }
    Ok(())
}

/// The links objects of a file hold, taken out of their values.
pub(super) fn detach(
    relations: &[Relation],
    inventory: Uuid,
    object: Uuid,
    values: &mut Value,
) -> Result<Vec<Link>> {
    let mut links = Vec::new();
    let Some(values) = values.as_object_mut() else {
        return Err(Error::invalid());
    };
    for relation in relations.iter().filter(|r| r.source == inventory) {
        if let Some(value) = values.remove(&relation.key) {
            links.extend(
                targets(relation, &value)?
                    .iter()
                    .map(|other| Link::new(relation, object, *other, false)),
            );
        }
    }
    Ok(links)
}

/// Before an object goes, the links that read the same both ways go with it: neither end
/// owns them. An object others point to is still refused by the database.
pub(super) async fn release(tx: &mut Tx, a: &Actor, object: Uuid) -> Result<()> {
    let links = db::rows(
        tx,
        "SELECT r.attribute_id AS relation,r.source_id AS source,r.target_id AS target \
         FROM inventory_relations r \
         JOIN inventory_relation_types t ON t.org_id=r.org_id AND t.attribute_id=r.attribute_id \
         WHERE r.org_id=$1 AND t.is_symmetric AND (r.source_id=$2 OR r.target_id=$2)",
        &[id(a.org), id(object)],
    )
    .await?
    .iter()
    .map(Link::read)
    .collect::<Result<Vec<_>>>()?;
    let relations: Vec<Relation> = readable(tx, a, None)
        .await?
        .into_iter()
        .filter(|r| r.symmetric)
        .collect();
    apply(tx, a, &relations, &[], &links, Some(object)).await?;
    Ok(())
}
