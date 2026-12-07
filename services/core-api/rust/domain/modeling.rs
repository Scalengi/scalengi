//! Native Modeling wire reducer. Pure; no transport, database, or host rendering.
use super::{Failure as Error, Result, ShapeRegistry};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
pub const MAX_BYTES: usize = 5_000_000;
pub const MAX_REVISION: u64 = 9_007_199_254_740_991;
/// Containers nested inside one another, at most. Every walk up the parents
/// of a node is then a fixed number of steps, whatever the document holds.
pub const MAX_NESTING: usize = 32;
fn invalid() -> Error {
    Error::Invalid
}
fn conflict() -> Error {
    Error::Conflict
}
pub fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.encode_utf16().count() <= 120
        && !matches!(s, "__proto__" | "prototype" | "constructor")
}
fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key].as_str().ok_or_else(invalid)
}
fn number(v: &Value, min: f64, max: f64) -> bool {
    v.as_f64()
        .is_some_and(|n| n.is_finite() && n >= min && n <= max)
}
fn only(v: &Value, keys: &[&str]) -> Result<()> {
    if !v
        .as_object()
        .is_some_and(|o| o.keys().all(|k| keys.contains(&k.as_str())))
    {
        return Err(invalid());
    }
    Ok(())
}
/// Precise point of a link end, relative to its shape bounds (Modeling alpha.21).
fn anchor(v: &Value) -> bool {
    v.as_object().is_some_and(|o| o.len() == 2)
        && number(&v["x"], 0., 1.)
        && number(&v["y"], 0., 1.)
}
/// Bend points of a link, in diagram coordinates.
fn waypoints(v: &Value) -> bool {
    v.as_array().is_some_and(|points| {
        points.len() <= 64
            && points.iter().all(|p| {
                p.as_object().is_some_and(|o| o.len() == 2)
                    && number(&p["x"], -1e6, 1e6)
                    && number(&p["y"], -1e6, 1e6)
            })
    })
}
/// Farthest a text may be moved from its default place (Modeling 1.0.0, cc94b9e).
const MAX_LABEL_OFFSET: f64 = 2_000.;
/// Hand-moved text of a shape or link, in diagram pixels.
fn label_offset(v: &Value) -> bool {
    v.as_object().is_some_and(|o| o.len() == 2)
        && number(&v["x"], -MAX_LABEL_OFFSET, MAX_LABEL_OFFSET)
        && number(&v["y"], -MAX_LABEL_OFFSET, MAX_LABEL_OFFSET)
}
/// Where a link's text sits: along its route, over or beside the line, moved by hand.
fn label_position(v: &Value) -> bool {
    v.as_object().is_some_and(|o| {
        o.keys()
            .all(|k| ["along", "beside", "offset"].contains(&k.as_str()))
    }) && v["along"]
        .as_str()
        .is_some_and(|s| ["start", "middle", "end"].contains(&s))
        && v["beside"].is_boolean()
        && v.get("offset").is_none_or(label_offset)
}
fn properties(v: &Value) -> Result<()> {
    let o = v.as_object().ok_or_else(invalid)?;
    if o.len() > 100
        || o.iter().any(|(k, v)| {
            !identifier(k)
                || k.encode_utf16().count() > 80
                || !(v.is_null()
                    || v.is_boolean()
                    || v.as_str().is_some_and(|s| s.encode_utf16().count() <= 1000)
                    || number(v, -1e6, 1e6))
        })
    {
        return Err(invalid());
    }
    Ok(())
}
fn style(v: &Value) -> Result<()> {
    for (k, v) in v.as_object().ok_or_else(invalid)? {
        let valid = match k.as_str() {
            "fill" | "stroke" | "textColor" => v.as_str().is_some_and(|s| {
                s.len() == 7
                    && s.starts_with('#')
                    && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
            }),
            "strokeWidth" => number(v, 0., 12.),
            "fontSize" => number(v, 8., 96.),
            "opacity" => number(v, 0., 1.),
            "dashed" | "bold" | "italic" | "animated" => v.is_boolean(),
            "textAlign" => v
                .as_str()
                .is_some_and(|s| ["left", "center", "right"].contains(&s)),
            "routing" => v
                .as_str()
                .is_some_and(|s| ["smoothstep", "straight", "default"].contains(&s)),
            _ => false,
        };
        if !valid {
            return Err(invalid());
        }
    }
    Ok(())
}
pub fn validate(doc: &Value, p: &dyn ShapeRegistry) -> Result<()> {
    only(doc, &["schemaVersion", "id", "title", "nodes", "edges"])?;
    if doc["schemaVersion"] != 1
        || !identifier(string(doc, "id")?)
        || string(doc, "title")?.encode_utf16().count() > 300
    {
        return Err(invalid());
    }
    let nodes = doc["nodes"].as_array().ok_or_else(invalid)?;
    let edges = doc["edges"].as_array().ok_or_else(invalid)?;
    if nodes.len() > 10000 || edges.len() > 30000 || serde_json::to_vec(doc)?.len() > MAX_BYTES {
        return Err(invalid());
    }
    let mut node_map = HashMap::new();
    let mut all = HashSet::new();
    for n in nodes {
        only(
            n,
            &[
                "id",
                "shapeId",
                "label",
                "position",
                "size",
                "properties",
                "style",
                "parentId",
                "attachedToId",
                "labelOffset",
            ],
        )?;
        let key = string(n, "id")?;
        let shape = string(n, "shapeId")?;
        if !identifier(key)
            || !identifier(shape)
            || p.shape(shape).is_none()
            || !all.insert(key)
            || string(n, "label")?.encode_utf16().count() > 300
        {
            return Err(invalid());
        }
        only(&n["position"], &["x", "y"])?;
        only(&n["size"], &["width", "height"])?;
        if !number(&n["position"]["x"], -1e6, 1e6)
            || !number(&n["position"]["y"], -1e6, 1e6)
            || !number(&n["size"]["width"], 24., 1e5)
            || !number(&n["size"]["height"], 24., 1e5)
        {
            return Err(invalid());
        }
        if n.get("parentId")
            .is_some_and(|v| !v.as_str().is_some_and(identifier))
            || n.get("attachedToId")
                .is_some_and(|v| !v.as_str().is_some_and(|h| identifier(h) && h != key))
        {
            return Err(invalid());
        }
        if n.get("labelOffset").is_some_and(|v| !label_offset(v)) {
            return Err(invalid());
        }
        properties(&n["properties"])?;
        if let Some(s) = n.get("style") {
            style(s)?;
        }
        node_map.insert(key, n);
    }
    for e in edges {
        only(
            e,
            &[
                "id",
                "sourceNodeId",
                "targetNodeId",
                "sourcePort",
                "targetPort",
                "sourceAnchor",
                "targetAnchor",
                "waypoints",
                "kind",
                "label",
                "labelPosition",
                "properties",
                "style",
            ],
        )?;
        let key = string(e, "id")?;
        if !identifier(key)
            || !all.insert(key)
            || !identifier(string(e, "kind")?)
            || !node_map.contains_key(string(e, "sourceNodeId")?)
            || !node_map.contains_key(string(e, "targetNodeId")?)
            || string(e, "label")?.encode_utf16().count() > 300
        {
            return Err(invalid());
        }
        for port in ["sourcePort", "targetPort"] {
            if e.get(port)
                .is_some_and(|v| !v.as_str().is_some_and(identifier))
            {
                return Err(invalid());
            }
        }
        if ["sourceAnchor", "targetAnchor"]
            .iter()
            .any(|key| e.get(*key).is_some_and(|v| !anchor(v)))
            || e.get("waypoints").is_some_and(|v| !waypoints(v))
            || e.get("labelPosition").is_some_and(|v| !label_position(v))
        {
            return Err(invalid());
        }
        properties(&e["properties"])?;
        if let Some(s) = e.get("style") {
            style(s)?;
        }
    }
    for n in nodes {
        let shape = p.shape(string(n, "shapeId")?).ok_or_else(invalid)?;
        let parent = n.get("parentId").and_then(Value::as_str);
        let required = shape["requiredParent"].as_array().ok_or_else(invalid)?;
        if !required.is_empty()
            && !parent
                .and_then(|k| node_map.get(k))
                .is_some_and(|v| required.contains(&v["shapeId"]))
        {
            return Err(invalid());
        }
        // An attached shape sits on the outline of an accepted host:
        // the host is not itself attached, and both share the same container.
        if let Some(host) = n.get("attachedToId").and_then(Value::as_str) {
            let hn = node_map.get(host).ok_or_else(invalid)?;
            let hs = p.shape(string(hn, "shapeId")?).ok_or_else(invalid)?;
            let hosts = shape["attachment"]["hosts"]
                .as_array()
                .ok_or_else(invalid)?;
            if hn.get("attachedToId").is_some()
                || !(hosts.contains(&hs["family"]) || hosts.contains(&hn["shapeId"]))
                || hn.get("parentId").and_then(Value::as_str) != parent
            {
                return Err(invalid());
            }
        }
        if let Some(parent) = parent {
            let pn = node_map.get(parent).ok_or_else(invalid)?;
            let ps = p.shape(string(pn, "shapeId")?).ok_or_else(invalid)?;
            if !ps["container"]["accepts"]
                .as_array()
                .is_some_and(|a| a.contains(&n["shapeId"]))
            {
                return Err(invalid());
            }
            // A cycle never ends, so it is refused by the same bound as a deep nesting.
            let mut current = Some(parent);
            let mut depth = 0;
            while let Some(key) = current {
                depth += 1;
                if depth > MAX_NESTING {
                    return Err(invalid());
                }
                current = node_map.get(key).and_then(|v| v["parentId"].as_str());
            }
        }
    }
    Ok(())
}
fn path(m: &Value) -> Result<Vec<&str>> {
    let kind = string(m, "kind")?;
    let paths = m["path"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .map(|v| v.as_str().ok_or_else(invalid))
        .collect::<Result<Vec<_>>>()?;
    if paths
        .iter()
        .any(|k| !identifier(k) || k.encode_utf16().count() > 80)
    {
        return Err(invalid());
    }
    let fields = if kind == "node" {
        &[
            "shapeId",
            "label",
            "position",
            "size",
            "parentId",
            "attachedToId",
            "labelOffset",
        ][..]
    } else {
        &[
            "sourceNodeId",
            "targetNodeId",
            "sourcePort",
            "targetPort",
            "sourceAnchor",
            "targetAnchor",
            "waypoints",
            "kind",
            "label",
            "labelPosition",
        ][..]
    };
    if !(paths.len() == 1 && fields.contains(&paths[0])
        || paths.len() == 2 && ["style", "properties"].contains(&paths[0]))
    {
        return Err(invalid());
    }
    Ok(paths)
}
pub fn transaction(raw: &Value) -> Result<()> {
    only(
        raw,
        &[
            "protocolVersion",
            "id",
            "documentId",
            "baseRevision",
            "mutations",
        ],
    )?;
    if raw["protocolVersion"] != 1
        || uuid::Uuid::parse_str(string(raw, "id")?).is_err()
        || uuid::Uuid::parse_str(string(raw, "documentId")?).is_err()
        || !raw["baseRevision"]
            .as_u64()
            .is_some_and(|n| n <= MAX_REVISION)
        || serde_json::to_vec(raw)?.len() > MAX_BYTES
    {
        return Err(invalid());
    }
    let mutations = raw["mutations"].as_array().ok_or_else(invalid)?;
    if mutations.is_empty() || mutations.len() > 100000 {
        return Err(invalid());
    }
    let mut seen = HashSet::new();
    let mut whole = HashSet::new();
    let mut fields = HashSet::new();
    for m in mutations {
        let typ = string(m, "type")?;
        let key = if typ == "title" {
            only(m, &["type", "before", "after"])?;
            string(m, "before")?;
            string(m, "after")?;
            "title".to_owned()
        } else {
            let kind = string(m, "kind")?;
            if !["node", "edge"].contains(&kind) {
                return Err(invalid());
            }
            if typ == "set" {
                only(m, &["type", "kind", "id", "path", "before", "after"])?;
                let key = string(m, "id")?;
                if !identifier(key) {
                    return Err(invalid());
                }
                let _ = path(m)?;
                for state in ["before", "after"] {
                    let s = &m[state];
                    only(s, &["exists", "value"])?;
                    if !s["exists"].is_boolean() || s["exists"] == true && s.get("value").is_none()
                    {
                        return Err(invalid());
                    }
                }
                let entity = format!("{kind}:{key}");
                if whole.contains(&entity) {
                    return Err(invalid());
                }
                fields.insert(entity.clone());
                format!("{entity}:{}", m["path"])
            } else if ["add", "remove"].contains(&typ) {
                only(m, &["type", "kind", "element"])?;
                let key = string(&m["element"], "id")?;
                if !identifier(key) {
                    return Err(invalid());
                }
                let entity = format!("{kind}:{key}");
                if fields.contains(&entity) {
                    return Err(invalid());
                }
                whole.insert(entity.clone());
                entity
            } else {
                return Err(invalid());
            }
        };
        if !seen.insert(key) {
            return Err(invalid());
        }
    }
    Ok(())
}
fn read_field<'a>(element: &'a Value, path: &[&str]) -> Option<&'a Value> {
    if path.len() == 1 {
        element.get(path[0])
    } else {
        element.get(path[0]).and_then(|v| v.get(path[1]))
    }
}
fn field_state(v: Option<&Value>) -> Value {
    match v {
        Some(v) => json!({"exists":true,"value":v}),
        None => json!({"exists":false}),
    }
}
/// Position of every node and edge of a document by identifier, kept while mutations apply.
struct Places {
    nodes: Option<HashMap<String, usize>>,
    edges: Option<HashMap<String, usize>>,
}
impl Places {
    fn index(doc: &Value, list: &str) -> HashMap<String, usize> {
        doc[list]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .enumerate()
                    .filter_map(|(i, v)| Some((v["id"].as_str()?.to_owned(), i)))
                    .collect()
            })
            .unwrap_or_default()
    }
    fn of(doc: &Value) -> Self {
        Self {
            nodes: Some(Self::index(doc, "nodes")),
            edges: Some(Self::index(doc, "edges")),
        }
    }
    fn list<'a>(&'a mut self, doc: &Value, list: &str) -> &'a mut HashMap<String, usize> {
        let slot = if list == "nodes" {
            &mut self.nodes
        } else {
            &mut self.edges
        };
        slot.get_or_insert_with(|| Self::index(doc, list))
    }
    fn position(&mut self, doc: &Value, list: &str, key: &str) -> Option<usize> {
        self.list(doc, list).get(key).copied()
    }
    fn holds(&mut self, doc: &Value, key: &str) -> bool {
        self.list(doc, "nodes").contains_key(key) || self.list(doc, "edges").contains_key(key)
    }
    fn added(&mut self, list: &str, key: &str, at: usize) {
        let slot = if list == "nodes" {
            &mut self.nodes
        } else {
            &mut self.edges
        };
        if let Some(map) = slot {
            map.insert(key.to_owned(), at);
        }
    }
    fn removed(&mut self, list: &str) {
        if list == "nodes" {
            self.nodes = None;
        } else {
            self.edges = None;
        }
    }
}
#[cfg(test)]
pub fn apply(doc: &Value, revision: u64, tx: &Value, p: &dyn ShapeRegistry) -> Result<Value> {
    apply_with(doc, revision, tx, p, super::semantics::Guidance::ALL)
}
/// Applies a transaction; only the notation rules `guidance` keeps on may refuse it.
pub fn apply_with(
    doc: &Value,
    revision: u64,
    tx: &Value,
    p: &dyn ShapeRegistry,
    guidance: super::semantics::Guidance,
) -> Result<Value> {
    transaction(tx)?;
    if tx["documentId"] != doc["id"] || tx["baseRevision"].as_u64().ok_or_else(invalid)? > revision
    {
        return Err(conflict());
    }
    let mut next = doc.clone();
    // Where each element sits, so that a mutation does not scan the lists.
    // A removal shifts the positions after it: the list is indexed again when next needed.
    let mut places = Places::of(&next);
    for m in tx["mutations"].as_array().ok_or_else(invalid)? {
        let typ = string(m, "type")?;
        if typ == "title" {
            if next["title"] != m["before"] {
                return Err(conflict());
            }
            next["title"] = m["after"].clone();
            continue;
        }
        let list_key = if m["kind"] == "node" {
            "nodes"
        } else {
            "edges"
        };
        let key = if typ == "set" {
            &m["id"]
        } else {
            &m["element"]["id"]
        };
        let key = key.as_str().ok_or_else(invalid)?;
        if typ == "add" && places.holds(&next, key) {
            return Err(conflict());
        }
        let index = if typ == "add" {
            None
        } else {
            places.position(&next, list_key, key)
        };
        let list = next[list_key].as_array_mut().ok_or_else(invalid)?;
        if typ == "add" {
            list.push(m["element"].clone());
            places.added(list_key, key, list.len() - 1);
        } else if typ == "remove" {
            let i = index.ok_or_else(conflict)?;
            if list[i] != m["element"] {
                return Err(conflict());
            }
            list.remove(i);
            places.removed(list_key);
        } else {
            let i = index.ok_or_else(conflict)?;
            let path = path(m)?;
            if field_state(read_field(&list[i], &path)) != m["before"] {
                return Err(conflict());
            }
            let obj = list[i].as_object_mut().ok_or_else(invalid)?;
            let target = if path.len() == 1 {
                &mut *obj
            } else {
                obj.entry(path[0])
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
                    .ok_or_else(invalid)?
            };
            let key = *path.last().ok_or_else(invalid)?;
            if m["after"]["exists"] == true {
                target.insert(key.to_owned(), m["after"]["value"].clone());
            } else {
                target.remove(key);
            }
            if path.len() == 2
                && path[0] == "style"
                && obj["style"].as_object().is_some_and(|o| o.is_empty())
            {
                obj.remove("style");
            }
        }
    }
    if revision >= MAX_REVISION {
        return Err(invalid());
    }
    validate(&next, p)?;
    let prior = super::semantics::issues_with(doc, p, guidance)?;
    let after = super::semantics::issues_with(&next, p, guidance)?;
    if !after.is_subset(&prior) {
        return Err(invalid());
    }
    Ok(next)
}
pub fn scope(doc: &Value, requested: &[String]) -> Result<Vec<String>> {
    let nodes = doc["nodes"].as_array().ok_or_else(invalid)?;
    let edges = doc["edges"].as_array().ok_or_else(invalid)?;
    let present: HashSet<_> = nodes
        .iter()
        .chain(edges)
        .filter_map(|n| n["id"].as_str())
        .collect();
    let mut ids: HashSet<String> = requested
        .iter()
        .filter(|i| present.contains(i.as_str()))
        .cloned()
        .collect();
    for e in edges {
        if ids.contains(string(e, "id")?) {
            ids.insert(string(e, "sourceNodeId")?.to_owned());
            ids.insert(string(e, "targetNodeId")?.to_owned());
        }
    }
    // One pass builds who holds whom; the walks below then cost the size
    // of the answer instead of a scan of every node for each element.
    let mut parent_of: HashMap<&str, &str> = HashMap::new();
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for n in nodes {
        if let (Some(key), Some(parent)) = (n["id"].as_str(), n["parentId"].as_str()) {
            parent_of.insert(key, parent);
            children.entry(parent).or_default().push(key);
        }
    }
    let roots: Vec<String> = ids.iter().cloned().collect();
    let mut pending = roots.clone();
    while let Some(key) = pending.pop() {
        for child in children.get(key.as_str()).into_iter().flatten() {
            if ids.insert((*child).to_owned()) {
                pending.push((*child).to_owned());
            }
        }
    }
    for root in &roots {
        let mut parent = parent_of.get(root.as_str()).copied();
        let mut steps = 0;
        while let Some(p) = parent {
            steps += 1;
            if steps > nodes.len() {
                return Err(invalid());
            }
            // Its own ancestors were added with it.
            if !ids.insert(p.to_owned()) {
                break;
            }
            parent = parent_of.get(p).copied();
        }
    }
    let mut result: Vec<_> = ids.into_iter().collect();
    result.sort();
    Ok(result)
}
pub fn transaction_ids(tx: &Value) -> Result<Vec<String>> {
    transaction(tx)?;
    let mut ids = HashSet::new();
    for m in tx["mutations"].as_array().ok_or_else(invalid)? {
        if m["type"] == "title" {
            continue;
        }
        if m["type"] == "set" {
            ids.insert(string(m, "id")?.to_owned());
            let path = path(m)?;
            if ["parentId", "attachedToId", "sourceNodeId", "targetNodeId"].contains(&path[0]) {
                for state in ["before", "after"] {
                    if m[state]["exists"] == true
                        && let Some(s) = m[state]["value"].as_str()
                    {
                        ids.insert(s.to_owned());
                    }
                }
            }
        } else {
            let e = &m["element"];
            ids.insert(string(e, "id")?.to_owned());
            for key in if m["kind"] == "edge" {
                &["sourceNodeId", "targetNodeId"][..]
            } else {
                &["parentId", "attachedToId"][..]
            } {
                if let Some(s) = e[*key].as_str() {
                    ids.insert(s.to_owned());
                }
            }
        }
    }
    Ok(ids.into_iter().collect())
}
