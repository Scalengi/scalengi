//! What the draft changes compared with the version in force (backlog item 31, ADR 0043).
//!
//! Elements are matched by their stable ID. A change of meaning is a change of label, type,
//! connection ends, properties, membership, responsibilities or links. A layout change is a
//! change of position, size, style, waypoints, anchors or text placement only. The split is
//! read from the generic document fields, so no notation needs its own list.
use super::public::{link_snapshot, responsibility_snapshot, snapshot};
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Tx, id},
    modules::{authorization::public::Actor, catalog::public as catalog},
    protocol::Protocol,
};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

/// Fields that only place or style an element: they never change its meaning.
const LAYOUT: [&str; 11] = [
    "position",
    "size",
    "style",
    "labelOffset",
    "labelPosition",
    "waypoints",
    "sourcePort",
    "targetPort",
    "sourceAnchor",
    "targetAnchor",
    "zIndex",
];
/// The record fields a reader of the diagram sees.
const RECORD: [&str; 3] = ["name", "description", "categoryId"];
/// The largest page of changes.
const MAXIMUM_PAGE: i64 = 100;

/// One element of the comparison, in the order the list shows it.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Change {
    pub element: String,
    pub kind: &'static str,
    pub change: &'static str,
    pub shape: Value,
    pub label: Value,
    pub before: Value,
    pub aspects: Vec<&'static str>,
}
impl Change {
    pub(super) fn meaning(&self) -> bool {
        self.change != "changed" || self.aspects.iter().any(|a| *a != "layout")
    }
    fn json(&self) -> Value {
        json!({
            "elementId": self.element,
            "kind": self.kind,
            "change": self.change,
            "shapeId": self.shape,
            "label": self.label,
            "labelBefore": self.before,
            "aspects": self.aspects,
            "layoutOnly": !self.meaning(),
        })
    }
}

/// The parts of a frozen or current diagram that the comparison reads.
pub(super) struct Side<'a> {
    pub document: &'a Value,
    pub responsibilities: &'a Value,
    pub links: &'a Value,
}

fn elements<'a>(document: &'a Value, key: &str) -> BTreeMap<String, &'a Value> {
    document[key]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item["id"].as_str().map(|k| (k.to_owned(), item)))
                .collect()
        })
        .unwrap_or_default()
}
/// The responsibilities or links of each element, as comparable sets.
fn per_element(rows: &Value, fields: &[&str]) -> BTreeMap<String, BTreeSet<String>> {
    let mut result: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for row in rows.as_array().map(Vec::as_slice).unwrap_or_default() {
        let Some(element) = row["elementId"].as_str() else {
            continue;
        };
        let key = fields
            .iter()
            .map(|f| row[*f].to_string())
            .collect::<Vec<_>>()
            .join("|");
        result.entry(element.to_owned()).or_default().insert(key);
    }
    result
}
fn aspect(field: &str) -> &'static str {
    match field {
        "label" => "label",
        "shapeId" | "kind" => "type",
        "sourceNodeId" | "targetNodeId" => "ends",
        "parentId" | "attachedToId" => "parent",
        _ if LAYOUT.contains(&field) => "layout",
        // Any other field of a node or a relation is part of what it means.
        _ => "properties",
    }
}
fn field_aspects(before: &Value, after: &Value) -> BTreeSet<&'static str> {
    let empty = Map::new();
    let (b, a) = (
        before.as_object().unwrap_or(&empty),
        after.as_object().unwrap_or(&empty),
    );
    b.keys()
        .chain(a.keys())
        .filter(|k| k.as_str() != "id")
        .filter(|k| b.get(*k).unwrap_or(&Value::Null) != a.get(*k).unwrap_or(&Value::Null))
        .map(|k| aspect(k))
        .collect()
}

/// Compares two diagrams element by element. Order: removed, added, then changed with
/// meaning first, each by label.
pub(super) fn compare(before: &Side, after: &Side) -> Vec<Change> {
    let roles = ["type", "subjectType", "subjectId"];
    let targets = ["targetType", "targetId", "targetElementId", "label", "url"];
    let (rb, ra) = (
        per_element(before.responsibilities, &roles),
        per_element(after.responsibilities, &roles),
    );
    let (lb, la) = (
        per_element(before.links, &targets),
        per_element(after.links, &targets),
    );
    let empty = BTreeSet::new();
    let mut changes = Vec::new();
    for (key, kind) in [("nodes", "node"), ("edges", "edge")] {
        let (old, new) = (
            elements(before.document, key),
            elements(after.document, key),
        );
        for (element, item) in &old {
            if !new.contains_key(element) {
                changes.push(Change {
                    element: element.clone(),
                    kind,
                    change: "removed",
                    shape: item
                        .get("shapeId")
                        .or(item.get("kind"))
                        .cloned()
                        .unwrap_or(Value::Null),
                    label: item["label"].clone(),
                    before: item["label"].clone(),
                    aspects: vec![],
                });
            }
        }
        for (element, item) in &new {
            let shape = item
                .get("shapeId")
                .or(item.get("kind"))
                .cloned()
                .unwrap_or(Value::Null);
            let Some(previous) = old.get(element) else {
                changes.push(Change {
                    element: element.clone(),
                    kind,
                    change: "added",
                    shape,
                    label: item["label"].clone(),
                    before: Value::Null,
                    aspects: vec![],
                });
                continue;
            };
            let mut aspects = field_aspects(previous, item);
            if rb.get(element).unwrap_or(&empty) != ra.get(element).unwrap_or(&empty) {
                aspects.insert("responsibilities");
            }
            if lb.get(element).unwrap_or(&empty) != la.get(element).unwrap_or(&empty) {
                aspects.insert("links");
            }
            if !aspects.is_empty() {
                changes.push(Change {
                    element: element.clone(),
                    kind,
                    change: "changed",
                    shape,
                    label: item["label"].clone(),
                    before: previous["label"].clone(),
                    aspects: aspects.into_iter().collect(),
                });
            }
        }
    }
    let rank = |c: &Change| match c.change {
        "removed" => 0,
        "added" => 1,
        _ if c.meaning() => 2,
        _ => 3,
    };
    changes.sort_by(|x, y| {
        rank(x)
            .cmp(&rank(y))
            .then_with(|| {
                x.label
                    .as_str()
                    .unwrap_or("")
                    .cmp(y.label.as_str().unwrap_or(""))
            })
            .then_with(|| x.element.cmp(&y.element))
    });
    changes
}
/// The record fields that differ, and whether the title of the document changed.
pub(super) fn record_changes(before: &Value, after: &Value) -> Vec<&'static str> {
    RECORD
        .into_iter()
        .filter(|k| before[*k] != after[*k])
        .chain(
            (super::reading::translations_of(before) != super::reading::translations_of(after))
                .then_some("translations"),
        )
        .collect()
}

/// The changes of the draft since the version in force, paged. Authors, managers and the
/// validators of the open proposal read them; readers only see the published version.
pub(crate) async fn changes(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    q: &Value,
    p: &Protocol,
) -> Result<Value> {
    let open = super::versions::draft_access(tx, a, process).await?;
    // A validator who only reads sees the proposal waiting for them, nothing else.
    if q["proposal"] != "true" {
        super::reviews::history_access(tx, a, process, None)
            .await
            .map_err(|e| {
                if e.kind == crate::error::Kind::Forbidden {
                    Error::new(403, "PUBLISHED_VERSION_ONLY")
                } else {
                    e
                }
            })?;
    }
    // `proposal=true`: what the proposal in approval changes, for its validators.
    let proposal = if q["proposal"] == "true" {
        let open = open.ok_or_else(|| Error::new(409, "DRAFT_NOT_IN_APPROVAL"))?;
        Some(
            db::one(
                tx,
                "SELECT snapshot,responsibilities,links,metadata \
             FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
                &[
                    id(a.org),
                    id(process),
                    id(crate::modules::authorization::public::uuid(&open["id"])?),
                ],
            )
            .await?,
        )
    } else if let Some(version) = q["version"].as_str().filter(|v| !v.is_empty()) {
        // `version=<id>`: what an earlier version in force holds compared with the
        // published one. Internal copies (proposals never published) are not listed.
        let version = Uuid::parse_str(version).map_err(|_| Error::invalid())?;
        Some(
            db::rows(
                tx,
                "SELECT snapshot,responsibilities,links,metadata \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND id=$3 AND published_at IS NOT NULL \
             AND removed_at IS NULL",
                &[id(a.org), id(process), id(version)],
            )
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| Error::new(404, "NOT_FOUND"))?,
        )
    } else {
        None
    };
    let page = q["page"].as_i64().unwrap_or(1).max(1);
    let limit = q["limit"].as_i64().unwrap_or(50).clamp(1, MAXIMUM_PAGE);
    let base = db::rows(
        tx,
        "SELECT id,number,snapshot,responsibilities,links,metadata \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND published_at IS NOT NULL AND superseded_at IS NULL \
         LIMIT 1",
        &[id(a.org), id(process)],
    )
    .await?
    .into_iter()
    .next();
    let (current, record, responsibilities, links) = match proposal {
        Some(row) => (
            row["snapshot"].clone(),
            row["metadata"].clone(),
            row["responsibilities"].clone(),
            row["links"].clone(),
        ),
        None => (
            snapshot(tx, a, process, false, p).await?,
            catalog::process_record(tx, a, process).await?,
            responsibility_snapshot(tx, a, process).await?,
            link_snapshot(tx, a, process).await?,
        ),
    };
    let empty = json!({"nodes":[],"edges":[]});
    let none = json!([]);
    let before = match &base {
        Some(row) => Side {
            document: &row["snapshot"]["document"],
            responsibilities: &row["responsibilities"],
            links: &row["links"],
        },
        None => Side {
            document: &empty,
            responsibilities: &none,
            links: &none,
        },
    };
    let after = Side {
        document: &current["document"],
        responsibilities: &responsibilities,
        links: &links,
    };
    let all = compare(&before, &after);
    let count = |change: &str| all.iter().filter(|c| c.change == change).count();
    let layout = all.iter().filter(|c| !c.meaning()).count();
    let record_fields = base
        .as_ref()
        .map(|row| record_changes(&row["metadata"], &record))
        .unwrap_or_default();
    let offset = usize::try_from((page - 1) * limit).map_err(|_| Error::invalid())?;
    let items = all
        .iter()
        .skip(offset)
        .take(usize::try_from(limit).map_err(|_| Error::invalid())?)
        .map(Change::json)
        .collect::<Vec<_>>();
    Ok(json!({
        "base": base.as_ref().map(|row| json!({"id":row["id"],"number":row["number"]})),
        "record": record_fields,
        "summary": {
            "added": count("added"),
            "removed": count("removed"),
            "changed": count("changed") - layout,
            "layout": layout,
        },
        "changes": items,
        "total": all.len(),
        "page": page,
        "limit": limit,
    }))
}

#[cfg(test)]
mod tests {
    use super::{Side, compare, record_changes};
    use serde_json::{Value, json};

    fn node(id: &str, label: &str, x: i64) -> Value {
        json!({"id":id,"shapeId":"core:activity","label":label,"position":{"x":x,"y":0},
            "size":{"width":120,"height":60},"properties":{}})
    }
    fn side<'a>(document: &'a Value, roles: &'a Value, links: &'a Value) -> Side<'a> {
        Side {
            document,
            responsibilities: roles,
            links,
        }
    }

    #[test]
    fn splits_meaning_from_layout_and_orders_the_list() {
        let none = json!([]);
        let before = json!({"nodes":[node("a","Saisir",0),node("b","Vérifier",200),node("c","Livrer",400)],
            "edges":[{"id":"e","sourceNodeId":"a","targetNodeId":"b","kind":"default","label":"","properties":{}}]});
        let after = json!({"nodes":[node("a","Saisir",50),node("b","Contrôler",200),node("d","Facturer",600)],
            "edges":[{"id":"e","sourceNodeId":"a","targetNodeId":"d","kind":"default","label":"","properties":{},
                "waypoints":[{"x":1,"y":2}]}]});
        let roles =
            json!([{"elementId":"a","type":"responsible","subjectType":"user","subjectId":"u"}]);
        let changes = compare(&side(&before, &none, &none), &side(&after, &roles, &none));
        let summary: Vec<_> = changes
            .iter()
            .map(|c| (c.element.as_str(), c.change, c.aspects.clone(), c.meaning()))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("c", "removed", vec![], true),
                ("d", "added", vec![], true),
                ("e", "changed", vec!["ends", "layout"], true),
                ("b", "changed", vec!["label"], true),
                ("a", "changed", vec!["layout", "responsibilities"], true),
            ]
        );
        assert_eq!(changes[3].before, json!("Vérifier"));
    }

    #[test]
    fn a_move_alone_is_layout_and_links_count_as_meaning() {
        let none = json!([]);
        let before = json!({"nodes":[node("a","Saisir",0),node("b","Vérifier",0)],"edges":[]});
        let after = json!({"nodes":[node("a","Saisir",80),node("b","Vérifier",0)],"edges":[]});
        let links =
            json!([{"elementId":"b","targetType":"process","targetId":"p","targetElementId":null}]);
        let changes = compare(&side(&before, &none, &none), &side(&after, &none, &links));
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].element, "b");
        assert_eq!(changes[0].aspects, vec!["links"]);
        assert!(changes[0].meaning());
        assert_eq!(changes[1].aspects, vec!["layout"]);
        assert!(!changes[1].meaning());
        assert!(!changes[1].json()["layoutOnly"].is_null());
    }

    #[test]
    fn record_changes_ignore_status_and_owner() {
        let before =
            json!({"name":"A","description":"","categoryId":null,"status":"draft","ownerId":"x"});
        let after =
            json!({"name":"B","description":"","categoryId":null,"status":"active","ownerId":"y"});
        assert_eq!(record_changes(&before, &after), vec!["name"]);
        // A copy made before the translations existed has none.
        let mut translated = before.clone();
        translated["translations"] = json!({});
        assert!(record_changes(&before, &translated).is_empty());
        translated["translations"] = json!({"en":{"name":"B"}});
        assert_eq!(record_changes(&before, &translated), vec!["translations"]);
    }
}
