//! Relations of the metamodel (ADR 0055): a type of link between two inventory types, read
//! in both directions. A link is stored once, in `inventory_relations`; this module keeps
//! the types and their rules, `links` keeps the links. Row-level security hides a relation
//! from anyone who may not read both of its types.
use super::public::{definition, writable};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Statement, Tx, id, nullable, text},
    modules::authorization::public::{self as auth, Actor, uuid},
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// Attributes and relations of one type, together: both answer in the object values.
pub(super) const FIELD_LIMIT: usize = 100;

const RELATIONS: &str = "SELECT t.attribute_id AS id,t.key,t.inventory_id AS \"sourceTypeId\",\
                         t.target_inventory_id AS \"targetTypeId\",\
                         t.forward_label AS \"forwardLabel\",t.reverse_label AS \"reverseLabel\",\
                         t.description,t.targets_per_source AS \"targetsPerSource\",\
                         t.sources_per_target AS \"sourcesPerTarget\",\
                         t.target_required AS \"targetRequired\",\
                         t.source_required AS \"sourceRequired\",t.is_symmetric AS \"symmetric\",t.acyclic,\
                         t.version,t.created_at AS \"createdAt\",t.updated_at AS \"updatedAt\",\
                         d.name AS \"targetName\" \
                         FROM inventory_relation_types t \
                         JOIN inventory_definitions d ON d.org_id=t.org_id \
                         AND d.id=t.target_inventory_id \
                         WHERE t.org_id=$1";
const ORDER: &str = " ORDER BY t.inventory_id,t.position,lower(t.forward_label),t.attribute_id";

/// A relation the actor may read, with the rules its links follow.
#[derive(Clone)]
pub(super) struct Relation {
    pub id: Uuid,
    pub source: Uuid,
    pub target: Uuid,
    pub key: String,
    pub symmetric: bool,
    pub acyclic: bool,
    /// Several targets for one source, several sources for one target.
    pub targets: bool,
    pub sources: bool,
    pub target_required: bool,
    pub value: Value,
}
impl Relation {
    fn read(value: Value) -> Result<Self> {
        Ok(Self {
            id: uuid(&value["id"])?,
            source: uuid(&value["sourceTypeId"])?,
            target: uuid(&value["targetTypeId"])?,
            key: string(&value, "key")?.to_owned(),
            symmetric: value["symmetric"] == true,
            acyclic: value["acyclic"] == true,
            targets: value["targetsPerSource"] == "multiple",
            sources: value["sourcesPerTarget"] == "multiple",
            target_required: value["targetRequired"] == true,
            value,
        })
    }
    /// The relation as a field of its source type, as the API always showed it. A relation
    /// with both texts adds the target to its label: "uses" alone would not name a column.
    pub fn attribute(&self) -> Value {
        let forward = self.value["forwardLabel"].as_str().unwrap_or("");
        let label = if self.symmetric || !self.value["reverseLabel"].is_null() {
            format!(
                "{forward} {}",
                self.value["targetName"].as_str().unwrap_or("")
            )
        } else {
            forward.to_owned()
        };
        json!({
            "id": self.id,
            "key": self.key,
            "label": label.chars().take(120).collect::<String>(),
            "type": "relation",
            "required": self.target_required,
            "relationInventoryId": self.target,
            "relationCardinality": self.value["targetsPerSource"],
        })
    }
}

/// Every relation the actor may read, or those that start from one type.
pub(super) async fn readable(
    tx: &mut Tx,
    a: &Actor,
    source: Option<Uuid>,
) -> Result<Vec<Relation>> {
    let rows = match source {
        Some(source) => {
            db::rows(
                tx,
                Statement::new(RELATIONS)
                    .push(" AND t.inventory_id=$2")
                    .push(ORDER),
                &[id(a.org), id(source)],
            )
            .await?
        }
        None => db::rows(tx, Statement::new(RELATIONS).push(ORDER), &[id(a.org)]).await?,
    };
    rows.into_iter().map(Relation::read).collect()
}

/// Adds the relations of a type after its attributes.
pub(super) fn project(d: &mut Value, relations: &[Relation]) -> Result<()> {
    let key = uuid(&d["id"])?;
    let list = d["attributes"].as_array_mut().ok_or_else(Error::internal)?;
    list.extend(
        relations
            .iter()
            .filter(|r| r.source == key)
            .map(Relation::attribute),
    );
    Ok(())
}

/// The attributes of a definition without its relations: what the type itself stores.
pub(super) fn fields(d: &Value) -> Result<Vec<Value>> {
    Ok(d["attributes"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .filter(|attribute| attribute["type"] != "relation")
        .cloned()
        .collect())
}

/// Keys of every relation of a type, hidden ones included: an attribute may not take them.
pub(super) async fn reserved_keys(tx: &mut Tx, inventory: Uuid) -> Result<Vec<String>> {
    let row = db::one(
        tx,
        "SELECT to_jsonb(scalengi_relation_keys($1)) AS keys",
        &[id(inventory)],
    )
    .await?;
    Ok(row["keys"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|key| key.as_str().map(str::to_owned))
        .collect())
}

/// Refuses attributes that take the key of a relation, or too many fields in all.
pub(super) async fn check_fields(tx: &mut Tx, inventory: Uuid, fields: &[Value]) -> Result<()> {
    let reserved = reserved_keys(tx, inventory).await?;
    if fields
        .iter()
        .filter_map(|field| field["key"].as_str())
        .any(|key| reserved.iter().any(|taken| taken == key))
    {
        return Err(Error::new(409, "ALREADY_EXISTS"));
    }
    if fields.len() + reserved.len() > FIELD_LIMIT {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    Ok(())
}

/// The relations of the organization the actor may read. The number of links is for the
/// people who manage the metamodel.
pub(crate) async fn relations(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let manage = a.can("metamodel.manage");
    let counts: HashMap<String, Value> = if manage {
        db::rows(
            tx,
            "SELECT attribute_id AS id,count(*) AS links \
             FROM inventory_relations \
             WHERE org_id=$1 \
             GROUP BY attribute_id",
            &[id(a.org)],
        )
        .await?
        .into_iter()
        .map(|row| Ok((string(&row, "id")?.to_owned(), row["links"].clone())))
        .collect::<Result<_>>()?
    } else {
        HashMap::new()
    };
    let relations: Vec<Value> = readable(tx, a, None)
        .await?
        .into_iter()
        .map(|relation| {
            let links = if manage {
                counts
                    .get(&relation.id.to_string())
                    .cloned()
                    .unwrap_or(json!(0))
            } else {
                Value::Null
            };
            let mut value = shown(relation.value);
            value["links"] = links;
            value
        })
        .collect();
    Ok(json!({"relations":relations,"canEdit":manage}))
}
/// What leaves in an answer or a file: the name of the target only serves the server.
fn shown(mut value: Value) -> Value {
    if let Some(value) = value.as_object_mut() {
        value.remove("targetName");
    }
    value
}
/// The relations in the portable format: neither version nor name of the target.
pub(super) fn portable(relations: &[Relation]) -> Vec<Value> {
    relations
        .iter()
        .map(|relation| {
            let mut value = shown(relation.value.clone());
            if let Some(value) = value.as_object_mut() {
                for key in ["version", "createdAt", "updatedAt"] {
                    value.remove(key);
                }
            }
            value
        })
        .collect()
}

/// Rules that hold for any relation, whatever its links.
fn validate(v: &Value) -> Result<()> {
    let own = v["sourceTypeId"] == v["targetTypeId"];
    let symmetric = v["symmetric"] == true;
    let acyclic = v["acyclic"] == true;
    if (symmetric || acyclic) && !own
        || symmetric && acyclic
        || symmetric
            && (!v["reverseLabel"].is_null()
                || v["targetsPerSource"] != v["sourcesPerTarget"]
                || v["targetRequired"] != v["sourceRequired"])
        || ["__proto__", "prototype", "constructor"].contains(&string(v, "key")?)
    {
        return Err(Error::invalid());
    }
    Ok(())
}

fn parameters(a: &Actor, v: &Value) -> Result<Vec<Param>> {
    Ok(vec![
        id(a.org),
        id(uuid(&v["id"])?),
        id(uuid(&v["sourceTypeId"])?),
        id(uuid(&v["targetTypeId"])?),
        text(string(v, "key")?),
        text(string(v, "forwardLabel")?),
        nullable(&v["reverseLabel"]),
        text(string(v, "description")?),
        text(string(v, "targetsPerSource")?),
        text(string(v, "sourcesPerTarget")?),
        Param::Bool(v["targetRequired"] == true),
        Param::Bool(v["sourceRequired"] == true),
        Param::Bool(v["symmetric"] == true),
        Param::Bool(v["acyclic"] == true),
    ])
}

/// Adds a relation type. Its two types must be readable; the caller checked the rights.
pub(super) async fn insert(tx: &mut Tx, a: &Actor, v: &Value) -> Result<()> {
    validate(v)?;
    let source = uuid(&v["sourceTypeId"])?;
    let invalid = |_| Error::new(400, "INVENTORY_RELATION_INVALID");
    let d = definition(tx, a, source).await.map_err(invalid)?;
    definition(tx, a, uuid(&v["targetTypeId"])?)
        .await
        .map_err(invalid)?;
    let mut fields = fields(&d)?;
    fields.push(json!({"key":v["key"]}));
    check_fields(tx, source, &fields).await?;
    db::execute(
        tx,
        "INSERT INTO inventory_relation_types(org_id,attribute_id,inventory_id,\
         target_inventory_id,key,forward_label,reverse_label,description,targets_per_source,\
         sources_per_target,target_required,source_required,is_symmetric,acyclic,position) \
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,\
         coalesce((SELECT max(position) FROM inventory_relation_types \
         WHERE org_id=$1 AND inventory_id=$3),0)+1",
        &parameters(a, v)?,
    )
    .await?;
    Ok(())
}

/// A relation attribute of a file or of an earlier API client, as a relation whose text in
/// the other direction is still to write.
pub(super) fn from_attribute(source: &Value, attribute: &Value) -> Value {
    json!({
        "id": attribute["id"],
        "key": attribute["key"],
        "sourceTypeId": source,
        "targetTypeId": attribute["relationInventoryId"],
        "forwardLabel": attribute["label"],
        "reverseLabel": null,
        "description": "",
        "targetsPerSource": attribute["relationCardinality"],
        "sourcesPerTarget": "multiple",
        "targetRequired": attribute["required"] == true,
        "sourceRequired": false,
        "symmetric": false,
        "acyclic": false,
    })
}

struct Edge {
    source: Uuid,
    target: Uuid,
}
async fn edges(tx: &mut Tx, a: &Actor, relation: Uuid) -> Result<Vec<Edge>> {
    db::rows(
        tx,
        "SELECT source_id AS source,target_id AS target \
         FROM inventory_relations WHERE org_id=$1 AND attribute_id=$2",
        &[id(a.org), id(relation)],
    )
    .await?
    .iter()
    .map(|row| {
        Ok(Edge {
            source: uuid(&row["source"])?,
            target: uuid(&row["target"])?,
        })
    })
    .collect()
}

/// Objects on a loop, or between two loops: what stays once the ends are taken off.
fn looped(edges: &[Edge]) -> HashSet<Uuid> {
    let mut left: Vec<&Edge> = edges.iter().collect();
    loop {
        let sources: HashSet<Uuid> = left.iter().map(|e| e.source).collect();
        let targets: HashSet<Uuid> = left.iter().map(|e| e.target).collect();
        let before = left.len();
        left.retain(|e| targets.contains(&e.source) && sources.contains(&e.target));
        if left.len() == before {
            return left.iter().map(|e| e.source).collect();
        }
    }
}

/// Objects that appear more than once.
fn repeated(ids: impl Iterator<Item = Uuid>) -> HashSet<Uuid> {
    let mut seen = HashSet::new();
    ids.filter(|id| !seen.insert(*id)).collect()
}

/// What the stored links break in the rules `v`, per reason, with the objects concerned.
/// `sources` lists the objects of the source type when a target becomes required.
fn misfits(
    v: &Value,
    edges: &[Edge],
    sources: Option<&[Uuid]>,
) -> Vec<(&'static str, HashSet<Uuid>)> {
    let symmetric = v["symmetric"] == true;
    let mut found = Vec::new();
    let mut add = |reason, objects: HashSet<Uuid>| {
        if !objects.is_empty() {
            found.push((reason, objects));
        }
    };
    if symmetric {
        let pairs: HashSet<(Uuid, Uuid)> = edges.iter().map(|e| (e.source, e.target)).collect();
        add(
            "duplicate",
            edges
                .iter()
                .filter(|e| pairs.contains(&(e.target, e.source)))
                .map(|e| e.source)
                .collect(),
        );
        if v["targetsPerSource"] == "single" {
            add(
                "targets",
                repeated(edges.iter().flat_map(|e| [e.source, e.target])),
            );
        }
    } else {
        if v["targetsPerSource"] == "single" {
            add("targets", repeated(edges.iter().map(|e| e.source)));
        }
        if v["sourcesPerTarget"] == "single" {
            add("sources", repeated(edges.iter().map(|e| e.target)));
        }
    }
    if v["acyclic"] == true {
        add("loop", looped(edges));
    }
    if let Some(sources) = sources {
        let linked: HashSet<Uuid> = edges
            .iter()
            .flat_map(|e| [Some(e.source), symmetric.then_some(e.target)])
            .flatten()
            .collect();
        add(
            "required",
            sources
                .iter()
                .filter(|o| !linked.contains(o))
                .copied()
                .collect(),
        );
    }
    found
}

/// The rules of `v` against the stored links of the relation it replaces.
async fn conflicts(
    tx: &mut Tx,
    a: &Actor,
    current: Option<&Relation>,
    v: &Value,
) -> Result<Vec<(&'static str, HashSet<Uuid>)>> {
    let edges = match current {
        Some(current) => edges(tx, a, current.id).await?,
        None => Vec::new(),
    };
    if let Some(current) = current
        && !edges.is_empty()
        && (current.value["sourceTypeId"] != v["sourceTypeId"]
            || current.value["targetTypeId"] != v["targetTypeId"])
    {
        return Ok(vec![("types", edges.iter().map(|e| e.source).collect())]);
    }
    let sources = if v["targetRequired"] == true
        && current.is_none_or(|current| {
            !current.target_required || current.value["sourceTypeId"] != v["sourceTypeId"]
        }) {
        Some(
            db::rows(
                tx,
                "SELECT id FROM inventory_objects WHERE org_id=$1 AND inventory_id=$2",
                &[id(a.org), id(uuid(&v["sourceTypeId"])?)],
            )
            .await?
            .iter()
            .map(|row| uuid(&row["id"]))
            .collect::<Result<Vec<_>>>()?,
        )
    } else {
        None
    };
    Ok(misfits(v, &edges, sources.as_deref()))
}

async fn current(tx: &mut Tx, a: &Actor, key: Uuid) -> Result<Option<Relation>> {
    db::rows(
        tx,
        Statement::new(RELATIONS).push(" AND t.attribute_id=$2"),
        &[id(a.org), id(key)],
    )
    .await?
    .into_iter()
    .next()
    .map(Relation::read)
    .transpose()
}

/// Managing a relation takes the metamodel right, writing its source type and reading its
/// target type; a type out of reach answers as if it did not exist.
async fn manageable(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Option<Relation>> {
    a.require("metamodel.manage")?;
    if uuid(&v["id"])? != key {
        return Err(Error::invalid());
    }
    validate(v)?;
    // Both directions are written from now on; only an upgraded relation may lack one.
    if v["symmetric"] != true && v["reverseLabel"].is_null() {
        return Err(Error::invalid());
    }
    let invalid = |_| Error::new(400, "INVENTORY_RELATION_INVALID");
    definition(tx, a, uuid(&v["targetTypeId"])?)
        .await
        .map_err(invalid)?;
    writable(tx, a, uuid(&v["sourceTypeId"])?).await?;
    let current = current(tx, a, key).await?;
    if let Some(current) = &current {
        writable(tx, a, current.source).await?;
    }
    Ok(current)
}

/// What saving `v` would refuse, without saving anything.
pub(crate) async fn check_relation(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    let v = &v["relation"];
    let current = manageable(tx, a, key, v).await?;
    let mut blockers = Vec::new();
    for (reason, objects) in conflicts(tx, a, current.as_ref(), v).await? {
        let count = objects.len();
        let named = super::links::titles(tx, a, objects.into_iter().collect(), Some(5)).await?;
        blockers.push(json!({"reason":reason,"objects":named,"count":count}));
    }
    Ok(json!({ "blockers": blockers }))
}

/// "Applications uses Components", for the audit trail.
fn sentence(source: &Value, relation: &Value, target: &Value) -> String {
    let part = |value: &Value| value.as_str().unwrap_or("").to_owned();
    format!(
        "{} {} {}",
        part(&source["name"]),
        part(&relation["forwardLabel"]),
        part(&target["name"])
    )
}

pub(crate) async fn save_relation(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    let expected = &v["expectedVersion"];
    let v = &v["relation"];
    let current = manageable(tx, a, key, v).await?;
    let source = definition(tx, a, uuid(&v["sourceTypeId"])?).await?;
    let target = definition(tx, a, uuid(&v["targetTypeId"])?).await?;
    // The same sentence twice between the same two types says nothing more.
    let label = string(v, "forwardLabel")?.trim().to_lowercase();
    if readable(tx, a, Some(uuid(&v["sourceTypeId"])?))
        .await?
        .iter()
        .any(|other| {
            other.id != key
                && other.value["targetTypeId"] == v["targetTypeId"]
                && other.value["forwardLabel"]
                    .as_str()
                    .is_some_and(|l| l.trim().to_lowercase() == label)
        })
    {
        return Err(Error::new(409, "INVENTORY_RELATION_DUPLICATE"));
    }
    let mut details = json!({});
    match &current {
        Some(current) => {
            if current.value["version"] != *expected {
                return Err(Error::new(409, "INVENTORY_VERSION_CONFLICT"));
            }
            // Views, files and API clients know the relation by its key.
            if current.key != string(v, "key")? {
                return Err(Error::invalid());
            }
            if !conflicts(tx, a, Some(current), v).await?.is_empty() {
                return Err(Error::new(409, "INVENTORY_RELATION_CONFLICT"));
            }
            if current.value["sourceTypeId"] != v["sourceTypeId"] {
                let mut fields = fields(&source)?;
                fields.push(json!({"key":v["key"]}));
                check_fields(tx, uuid(&v["sourceTypeId"])?, &fields).await?;
            }
            auth::audit_field_changes(
                &mut details,
                &[
                    "forwardLabel",
                    "reverseLabel",
                    "description",
                    "targetsPerSource",
                    "sourcesPerTarget",
                    "targetRequired",
                    "sourceRequired",
                    "symmetric",
                    "acyclic",
                ],
                &current.value,
                v,
            );
            db::execute(
                tx,
                "UPDATE inventory_relation_types \
                 SET inventory_id=$3,target_inventory_id=$4,key=$5,forward_label=$6,\
                 reverse_label=$7,description=$8,targets_per_source=$9,sources_per_target=$10,\
                 target_required=$11,source_required=$12,is_symmetric=$13,acyclic=$14,\
                 version=version+1,updated_at=clock_timestamp() \
                 WHERE org_id=$1 AND attribute_id=$2",
                &parameters(a, v)?,
            )
            .await?;
        }
        None => {
            if !expected.is_null() {
                return Err(Error::new(409, "INVENTORY_VERSION_CONFLICT"));
            }
            if !conflicts(tx, a, None, v).await?.is_empty() {
                return Err(Error::new(409, "INVENTORY_RELATION_CONFLICT"));
            }
            details["creation"] = json!(true);
            insert(tx, a, v).await?;
        }
    }
    auth::audit_detail(
        tx,
        a,
        "inventory.relation.saved",
        key,
        Some(&sentence(&source, v, &target)),
        details,
    )
    .await?;
    relations(tx, a).await
}

pub(crate) async fn delete_relation(tx: &mut Tx, a: &Actor, key: Uuid, v: &Value) -> Result<Value> {
    a.require("metamodel.manage")?;
    let gone = current(tx, a, key)
        .await?
        .ok_or_else(|| Error::new(404, "NOT_FOUND"))?;
    let source = writable(tx, a, gone.source).await?;
    if gone.value["version"] != v["expectedVersion"] {
        return Err(Error::new(409, "INVENTORY_VERSION_CONFLICT"));
    }
    if !edges(tx, a, key).await?.is_empty() {
        return Err(Error::new(409, "INVENTORY_RELATION_IN_USE"));
    }
    db::execute(
        tx,
        "DELETE FROM inventory_relation_types WHERE org_id=$1 AND attribute_id=$2",
        &[id(a.org), id(key)],
    )
    .await?;
    let name = sentence(
        &source,
        &gone.value,
        &json!({"name":gone.value["targetName"]}),
    );
    auth::audit_detail(
        tx,
        a,
        "inventory.relation.deleted",
        key,
        Some(&name),
        Value::Null,
    )
    .await?;
    relations(tx, a).await
}

/// After an import: every rule of the relations that received links, or whose source type
/// received objects.
pub(super) async fn verify(tx: &mut Tx, a: &Actor, relations: &[&Relation]) -> Result<()> {
    for relation in relations {
        let mut fresh = (*relation).clone();
        // Checked as if the requirement was new: every object of the type needs its link.
        fresh.target_required = false;
        if let Some((reason, _)) = conflicts(tx, a, Some(&fresh), &relation.value)
            .await?
            .into_iter()
            .next()
        {
            return Err(Error::new(
                400,
                if reason == "required" {
                    "INVENTORY_VALUE_INVALID"
                } else {
                    "INVENTORY_RELATION_INVALID"
                },
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Edge, looped, misfits};
    use serde_json::json;
    use uuid::Uuid;

    fn edges(pairs: &[(u128, u128)]) -> Vec<Edge> {
        pairs
            .iter()
            .map(|(source, target)| Edge {
                source: Uuid::from_u128(*source),
                target: Uuid::from_u128(*target),
            })
            .collect()
    }

    #[test]
    fn loops_are_found_through_several_objects() {
        assert!(looped(&edges(&[(1, 2), (2, 3), (1, 3)])).is_empty());
        let found = looped(&edges(&[(1, 2), (2, 3), (3, 1), (4, 1), (3, 5)]));
        assert_eq!(found, [1, 2, 3].map(Uuid::from_u128).into());
    }

    #[test]
    fn links_are_compared_with_new_rules() {
        let reasons = |rules, links: &[(u128, u128)], sources: Option<&[Uuid]>| {
            misfits(&rules, &edges(links), sources)
                .into_iter()
                .map(|(reason, objects)| (reason, objects.len()))
                .collect::<Vec<_>>()
        };
        let one = json!({"targetsPerSource":"single","sourcesPerTarget":"multiple"});
        assert_eq!(reasons(one.clone(), &[(1, 2), (3, 2)], None), []);
        assert_eq!(reasons(one, &[(1, 2), (1, 3)], None), [("targets", 1)]);
        let owned = json!({"targetsPerSource":"multiple","sourcesPerTarget":"single"});
        assert_eq!(reasons(owned, &[(1, 2), (3, 2)], None), [("sources", 1)]);
        let both =
            json!({"targetsPerSource":"multiple","sourcesPerTarget":"multiple","symmetric":true});
        assert_eq!(reasons(both, &[(1, 2), (2, 1)], None), [("duplicate", 2)]);
        let pair =
            json!({"targetsPerSource":"single","sourcesPerTarget":"single","symmetric":true});
        assert_eq!(reasons(pair, &[(1, 2), (3, 1)], None), [("targets", 1)]);
        let many = json!({"targetsPerSource":"multiple","sourcesPerTarget":"multiple"});
        assert_eq!(
            reasons(many, &[(1, 2)], Some(&[1, 2].map(Uuid::from_u128))),
            [("required", 1)]
        );
    }
}
