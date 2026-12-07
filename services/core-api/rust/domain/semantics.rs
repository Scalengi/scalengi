//! Version-bound compatibility adapter for Modeling semantic issues (alpha.2 to alpha.14).
//! Tests compare these issue keys with the published package; rendering stays entirely in Modeling.
use super::{Failure as Error, Result, ShapeRegistry};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
fn truth(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
/// Data elements (alpha.14): linked by data associations only.
fn is_data(t: &str) -> bool {
    matches!(t, "bpmn:DataObjectReference" | "bpmn:DataStoreReference")
}
/// Artifacts (alpha.14): linked by plain associations only.
fn is_artifact(t: &str) -> bool {
    is_data(t) || matches!(t, "bpmn:TextAnnotation" | "bpmn:Group")
}
fn is_activity(t: &str) -> bool {
    t.ends_with("Task") || t == "bpmn:SubProcess" || t == "bpmn:CallActivity"
}
/// Distance under which a centre counts as lying on an outline.
const OUTLINE_TOLERANCE: f64 = 1.5;
/// `calledElement` is written unprefixed: letters, digits, `_`, `-`, `.`.
fn called_element(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}
/// Modeling guidance chosen by the organization: each library's notation rules
/// can be turned off. Declared pack relations, structure and access always apply.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Guidance {
    pub bpmn: bool,
    pub archimate: bool,
    pub grafcet: bool,
    pub uml: bool,
}
impl Guidance {
    /// Every rule of the package, as the parity fixtures check them.
    #[cfg(test)]
    pub const ALL: Self = Self {
        bpmn: true,
        archimate: true,
        grafcet: true,
        uml: true,
    };
    /// Reads `{bpmn, archimate, grafcet, uml}` settings; a missing key counts as off.
    pub fn from_settings(v: &Value) -> Self {
        let on = |k: &str| v[k] == true;
        Self {
            bpmn: on("bpmn"),
            archimate: on("archimate"),
            grafcet: on("grafcet"),
            uml: on("uml"),
        }
    }
}
#[cfg(test)]
pub fn issues(doc: &Value, p: &dyn ShapeRegistry) -> Result<HashSet<String>> {
    issues_with(doc, p, Guidance::ALL)
}
pub fn issues_with(
    doc: &Value,
    p: &dyn ShapeRegistry,
    guidance: Guidance,
) -> Result<HashSet<String>> {
    let bpmn = guidance.bpmn;
    let nodes = doc["nodes"].as_array().ok_or(Error::Invalid)?;
    let edges = doc["edges"].as_array().ok_or(Error::Invalid)?;
    let by_id: HashMap<_, _> = nodes.iter().map(|n| (text(&n["id"]), n)).collect();
    let definition = |n: &Value| p.shape(text(&n["shapeId"]));
    let kind = |n: &Value| {
        definition(n)
            .map(|d| text(&d["semanticType"]))
            .unwrap_or("")
    };
    let event = |n: &Value| {
        definition(n)
            .map(|d| text(&d["eventDefinition"]))
            .unwrap_or("")
    };
    let pool = |node: &Value| -> String {
        let mut n = Some(node);
        let mut seen = HashSet::new();
        while let Some(current) = n {
            if !seen.insert(text(&current["id"])) {
                break;
            }
            if kind(current) == "bpmn:Participant" {
                return text(&current["id"]).to_owned();
            }
            n = by_id.get(text(&current["parentId"])).copied();
        }
        "free-process".to_owned()
    };
    // Flow scope: the nearest expanded sub-process holding
    // the node, else its pool. A sequence flow never crosses its boundary.
    let scope = |node: &Value| -> String {
        let mut n = by_id.get(text(&node["parentId"])).copied();
        let mut seen = HashSet::new();
        while let Some(current) = n {
            if !seen.insert(text(&current["id"])) {
                break;
            }
            if kind(current) == "bpmn:SubProcess"
                && definition(current).is_some_and(|d| !d["container"].is_null())
            {
                return text(&current["id"]).to_owned();
            }
            n = by_id.get(text(&current["parentId"])).copied();
        }
        pool(node)
    };
    let rules: HashSet<_> = nodes
        .iter()
        .filter_map(|n| definition(n).and_then(|d| d["semanticRule"].as_str()))
        .collect();
    if rules.iter().any(|r| {
        !matches!(
            *r,
            "bpmnIssues" | "archimateIssues" | "grafcetIssues" | "umlIssues"
        )
    }) {
        return Err(Error::Incompatible);
    }
    let mut issues = declared_relations(doc, p)?;
    // Alpha.24: GRAFCET (IEC 60848) and UML 2.5.1 rules.
    if guidance.grafcet && rules.contains("grafcetIssues") {
        super::notation_rules::grafcet(doc, p, &mut issues);
    }
    if guidance.uml && rules.contains("umlIssues") {
        super::notation_rules::uml(doc, &mut issues);
    }
    for e in edges {
        let Some(a) = by_id.get(text(&e["sourceNodeId"])) else {
            continue;
        };
        let Some(b) = by_id.get(text(&e["targetNodeId"])) else {
            continue;
        };
        let mut add = |code: &str| {
            issues.insert(format!("{code}:{}", text(&e["id"])));
        };
        let at = kind(a);
        let bt = kind(b);
        if bpmn
            && rules.contains("bpmnIssues")
            && at.starts_with("bpmn:")
            && bt.starts_with("bpmn:")
        {
            let same = pool(a) == pool(b);
            if is_data(at) || is_data(bt) {
                let other = if is_data(at) { bt } else { at };
                if is_data(at) && is_data(bt) {
                    add("data-data");
                } else if !is_activity(other) && !other.ends_with("Event") {
                    add("data-endpoint");
                } else if is_data(at)
                    && matches!(
                        bt,
                        "bpmn:StartEvent" | "bpmn:IntermediateCatchEvent" | "bpmn:BoundaryEvent"
                    )
                {
                    // BPMN 2.0: catch events only produce data, throw events only consume it.
                    add("data-catch-input");
                } else if is_data(bt)
                    && matches!(at, "bpmn:EndEvent" | "bpmn:IntermediateThrowEvent")
                {
                    add("data-throw-output");
                }
                continue;
            }
            // A compensation boundary event reaches its compensation activity through
            // a directed association, never a sequence flow.
            if at == "bpmn:BoundaryEvent" && event(a) == "bpmn:CompensateEventDefinition" {
                if !is_activity(bt) || b["properties"]["bpmn:isForCompensation"] != true {
                    add("compensation-target");
                }
                continue;
            }
            if is_artifact(at) || is_artifact(bt) {
                if at == "bpmn:Group" || bt == "bpmn:Group" {
                    add("group-link");
                }
                continue;
            }
            let flow = if e["kind"] == "default" {
                if same { "sequence" } else { "message" }
            } else {
                text(&e["kind"])
            };
            if at == "bpmn:Lane" || bt == "bpmn:Lane" {
                add("lane-endpoint");
            }
            if flow == "sequence" {
                if !same || at == "bpmn:Participant" || bt == "bpmn:Participant" {
                    add("sequence-scope");
                } else if scope(a) != scope(b) {
                    add("sequence-subprocess");
                }
                if at == "bpmn:EndEvent" {
                    add("end-outgoing");
                }
                if bt == "bpmn:BoundaryEvent" {
                    add("boundary-incoming");
                }
                if at == "bpmn:BoundaryEvent"
                    && edges
                        .iter()
                        .find(|o| {
                            o["sourceNodeId"] == a["id"]
                                && o["kind"] != "message"
                                && !by_id
                                    .get(text(&o["targetNodeId"]))
                                    .is_some_and(|t| is_artifact(kind(t)))
                        })
                        .map(|o| &o["id"])
                        != Some(&e["id"])
                {
                    add("boundary-outgoing");
                }
                if bt == "bpmn:StartEvent" {
                    add("start-incoming");
                }
                if event(a) == "bpmn:LinkEventDefinition" && at == "bpmn:IntermediateThrowEvent" {
                    add("link-throw-outgoing");
                }
                if event(b) == "bpmn:LinkEventDefinition" && bt == "bpmn:IntermediateCatchEvent" {
                    add("link-catch-incoming");
                }
                if a["properties"]["bpmn:isForCompensation"] == true
                    || b["properties"]["bpmn:isForCompensation"] == true
                {
                    add("compensation-sequence");
                }
                if at == "bpmn:EventBasedGateway"
                    && !(bt == "bpmn:ReceiveTask"
                        || bt == "bpmn:IntermediateCatchEvent"
                            && [
                                "bpmn:MessageEventDefinition",
                                "bpmn:TimerEventDefinition",
                                "bpmn:ConditionalEventDefinition",
                                "bpmn:SignalEventDefinition",
                            ]
                            .contains(&event(b)))
                {
                    add("event-gateway-target");
                }
            } else if flow == "message" {
                if same {
                    add("message-scope");
                }
                let source = is_activity(at)
                    || at == "bpmn:Participant"
                    || ["bpmn:EndEvent", "bpmn:IntermediateThrowEvent"].contains(&at)
                        && event(a) == "bpmn:MessageEventDefinition";
                let target = is_activity(bt)
                    || bt == "bpmn:Participant"
                    || [
                        "bpmn:StartEvent",
                        "bpmn:IntermediateCatchEvent",
                        "bpmn:BoundaryEvent",
                    ]
                    .contains(&bt)
                        && event(b) == "bpmn:MessageEventDefinition";
                if !source || !target {
                    add("message-endpoints");
                }
            }
            if truth(&e["properties"]["bpmn:condition"]) || e["properties"]["bpmn:default"] == true
            {
                if flow != "sequence"
                    || !(is_activity(at)
                        || [
                            "bpmn:ExclusiveGateway",
                            "bpmn:InclusiveGateway",
                            "bpmn:ComplexGateway",
                        ]
                        .contains(&at))
                {
                    add("conditional-source");
                }
                if truth(&e["properties"]["bpmn:condition"])
                    && e["properties"]["bpmn:default"] == true
                {
                    add("default-condition");
                }
            }
        }
        if guidance.archimate
            && rules.contains("archimateIssues")
            && text(&a["shapeId"]).starts_with("archimate:")
            && text(&b["shapeId"]).starts_with("archimate:")
        {
            let relation = e["properties"].get("archimate:relationship");
            if relation.is_some_and(|r| {
                !r.as_str().is_some_and(|r| {
                    [
                        "Composition",
                        "Aggregation",
                        "Assignment",
                        "Realization",
                        "Serving",
                        "Access",
                        "Influence",
                        "Triggering",
                        "Flow",
                        "Association",
                        "Specialization",
                    ]
                    .contains(&r)
                })
            }) {
                add("archimate-relationship");
            }
            if a["id"] == b["id"] && relation != Some(&Value::String("Association".into())) {
                add("archimate-self-link");
            }
            if relation == Some(&Value::String("Triggering".into()))
                && ![
                    "Process",
                    "Function",
                    "Event",
                    "Service",
                    "WorkPackage",
                    "ValueStream",
                ]
                .iter()
                .any(|s| at.ends_with(s))
            {
                add("archimate-trigger-source");
            }
        }
    }
    if bpmn && rules.contains("bpmnIssues") {
        let mut defaults = HashMap::<&str, usize>::new();
        for e in edges {
            if e["properties"]["bpmn:default"] == true {
                *defaults.entry(text(&e["sourceNodeId"])).or_default() += 1;
            }
        }
        for n in nodes {
            let key = text(&n["id"]);
            let t = kind(n);
            if t == "bpmn:CallActivity"
                && let Some(called) = n["properties"]["bpmn:calledElement"].as_str()
                && !called.is_empty()
                && !called_element(called)
            {
                issues.insert(format!("call-element-name:{key}"));
            }
            if t == "bpmn:BoundaryEvent" {
                let host = by_id.get(text(&n["attachedToId"])).copied();
                match host.filter(|h| is_activity(kind(h))) {
                    None => {
                        issues.insert(format!("boundary-host:{key}"));
                    }
                    Some(h) => {
                        let f = |v: &Value, k: &str| v[k].as_f64().unwrap_or(0.);
                        let cx = f(&n["position"], "x") + f(&n["size"], "width") / 2.;
                        let cy = f(&n["position"], "y") + f(&n["size"], "height") / 2.;
                        let (x, y) = (f(&h["position"], "x"), f(&h["position"], "y"));
                        let (w, hh) = (f(&h["size"], "width"), f(&h["size"], "height"));
                        let inside = cx >= x - OUTLINE_TOLERANCE
                            && cx <= x + w + OUTLINE_TOLERANCE
                            && cy >= y - OUTLINE_TOLERANCE
                            && cy <= y + hh + OUTLINE_TOLERANCE;
                        let edge = (cx - x)
                            .abs()
                            .min((cx - x - w).abs())
                            .min((cy - y).abs())
                            .min((cy - y - hh).abs());
                        if !inside || edge > OUTLINE_TOLERANCE {
                            issues.insert(format!("boundary-outline:{key}"));
                        }
                    }
                }
                if n["properties"]["bpmn:cancelActivity"] == "false"
                    && matches!(
                        event(n),
                        "bpmn:ErrorEventDefinition" | "bpmn:CompensateEventDefinition"
                    )
                {
                    issues.insert(format!("boundary-interrupting:{key}"));
                }
            }
            if defaults.get(key).copied().unwrap_or(0) > 1 {
                issues.insert(format!("duplicate-default:{key}"));
            }
        }
    }
    Ok(issues)
}

/// Pack constraints are declarative metadata exported from the published artifact.
fn declared_relations(doc: &Value, p: &dyn ShapeRegistry) -> Result<HashSet<String>> {
    let nodes = doc["nodes"].as_array().ok_or(Error::Invalid)?;
    let edges = doc["edges"].as_array().ok_or(Error::Invalid)?;
    let by_id: HashMap<_, _> = nodes.iter().map(|n| (text(&n["id"]), n)).collect();
    let choices = |edge: &Value| {
        by_id
            .get(text(&edge["sourceNodeId"]))
            .and_then(|n| p.shape(text(&n["shapeId"])))
            .and_then(|shape| shape["relations"].as_array())
    };
    let resolve = |edge: &Value| {
        choices(edge).and_then(|relations| {
            let target = by_id.get(text(&edge["targetNodeId"]))?;
            relations.iter().find(|relation| {
                (text(&edge["kind"]) == "default" || relation["id"] == edge["kind"])
                    && relation["targets"]
                        .as_array()
                        .is_some_and(|targets| targets.contains(&target["shapeId"]))
            })
        })
    };
    let mut graphs: HashMap<&str, HashMap<&str, Vec<&str>>> = HashMap::new();
    for edge in edges {
        if let Some(relation) = resolve(edge).filter(|r| r["acyclic"] == true) {
            graphs
                .entry(text(&relation["id"]))
                .or_default()
                .entry(text(&edge["sourceNodeId"]))
                .or_default()
                .push(text(&edge["targetNodeId"]));
        }
    }
    let mut issues = HashSet::new();
    for edge in edges {
        if choices(edge).is_none() {
            continue;
        }
        let Some(relation) = resolve(edge) else {
            issues.insert(format!("pack-relation:{}", text(&edge["id"])));
            continue;
        };
        if relation["acyclic"] != true {
            continue;
        }
        let mut pending = vec![text(&edge["targetNodeId"])];
        let mut visited = HashSet::new();
        while let Some(id) = pending.pop() {
            if id == text(&edge["sourceNodeId"]) {
                issues.insert(format!("pack-cycle:{}", text(&edge["id"])));
                break;
            }
            if !visited.insert(id) {
                continue;
            }
            if let Some(targets) = graphs.get(text(&relation["id"])).and_then(|g| g.get(id)) {
                pending.extend(targets.iter().copied());
            }
        }
    }
    Ok(issues)
}
