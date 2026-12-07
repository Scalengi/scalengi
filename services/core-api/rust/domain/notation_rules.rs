//! GRAFCET (IEC 60848) and UML 2.5.1 structural rules mirrored from Modeling alpha.24
//! (`grafcetIssues`, `umlIssues`). Issue keys are `code:elementId`, exactly as the package
//! reports them; tests compare both on shared fixtures. Strings follow JavaScript rules
//! (whitespace, `trim`, `String(value)`) so that both sides read the same text.
use super::ShapeRegistry;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// JavaScript `\s` and `String.prototype.trim` whitespace.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0b}' | '\u{0c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}
fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}
fn trim_start(s: &str) -> &str {
    s.trim_start_matches(js_space)
}
fn trim_end(s: &str) -> &str {
    s.trim_end_matches(js_space)
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
/// JavaScript `String(value)` for document property values.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_owned(),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 1e21 => {
                if f == 0.0 {
                    "0".to_owned()
                } else {
                    format!("{f:.0}")
                }
            }
            Some(f) => f.to_string(),
            None => n.to_string(),
        },
        other => other.to_string(),
    }
}
fn issue(set: &mut HashSet<String>, code: &str, id: &str) {
    set.insert(format!("{code}:{id}"));
}

// ---------------------------------------------------------------- GRAFCET

/// Role of a GRAFCET occurrence: its shape family, `comment` without one.
fn grafcet_role<'a>(p: &'a dyn ShapeRegistry, node: &Value) -> Option<&'a str> {
    let shape = text(&node["shapeId"]);
    if !shape.starts_with("grafcet:") {
        return None;
    }
    let definition = p.shape(shape)?;
    Some(definition["family"].as_str().unwrap_or("comment"))
}
fn grafcet_type(node: &Value) -> &str {
    text(&node["shapeId"])
        .strip_prefix("grafcet:")
        .unwrap_or("")
}

pub fn grafcet(doc: &Value, p: &dyn ShapeRegistry, out: &mut HashSet<String>) {
    let empty = Vec::new();
    let nodes = doc["nodes"].as_array().unwrap_or(&empty);
    let edges = doc["edges"].as_array().unwrap_or(&empty);
    let by_id: HashMap<&str, &Value> = nodes.iter().map(|n| (text(&n["id"]), n)).collect();
    let role = |id: &str| by_id.get(id).and_then(|n| grafcet_role(p, n));
    let mut upstream: HashMap<&str, Vec<&Value>> = HashMap::new();
    let mut downstream: HashMap<&str, Vec<&Value>> = HashMap::new();
    const ALLOWED: [&str; 7] = [
        "step>transition",
        "step>junction",
        "step>action",
        "transition>step",
        "transition>junction",
        "junction>step",
        "junction>transition",
    ];
    for edge in edges {
        let (s, t) = (text(&edge["sourceNodeId"]), text(&edge["targetNodeId"]));
        let (Some(rs), Some(rt)) = (role(s), role(t)) else {
            continue;
        };
        let (source, target) = (by_id[s], by_id[t]);
        upstream
            .entry(text(&target["id"]))
            .or_default()
            .push(source);
        downstream
            .entry(text(&source["id"]))
            .or_default()
            .push(target);
        let pair = format!("{rs}>{rt}");
        let outgoing = grafcet_type(target) == "outgoing-reference";
        let incoming = grafcet_type(source) == "incoming-reference";
        let wrong = if rs == "reference" || rt == "reference" {
            !(rs == "transition" && outgoing) && !(incoming && rt == "step")
        } else if pair == "step>step" || pair == "transition>transition" {
            true
        } else if rs == "action" || rt == "action" {
            pair != "step>action"
        } else if rs == "comment" || rt == "comment" {
            true
        } else {
            !ALLOWED.contains(&pair.as_str())
        };
        if wrong {
            issue(out, "grafcet-link", text(&edge["id"]));
        }
    }
    let grafcet: Vec<&Value> = nodes
        .iter()
        .filter(|n| grafcet_role(p, n).is_some())
        .collect();
    let none: Vec<&Value> = Vec::new();
    for node in &grafcet {
        let id = text(&node["id"]);
        let kind = grafcet_type(node);
        let ups = upstream.get(id).unwrap_or(&none);
        let downs = downstream.get(id).unwrap_or(&none);
        let own = grafcet_role(p, node).unwrap_or("");
        if kind == "source-transition" && !ups.is_empty() {
            issue(out, "grafcet-source", id);
        }
        if kind == "sink-transition" && !downs.is_empty() {
            issue(out, "grafcet-sink", id);
        }
        if own == "action" && ups.len() > 1 {
            issue(out, "grafcet-action", id);
        }
        if own != "junction" {
            continue;
        }
        let roles = |list: &[&Value]| -> HashSet<&str> {
            list.iter().filter_map(|n| grafcet_role(p, n)).collect()
        };
        let (above, below) = (roles(ups), roles(downs));
        let mixed = above.len() > 1
            || below.len() > 1
            || above.iter().any(|r| below.contains(r))
            || above.contains("junction")
            || below.contains("junction");
        let pick = |r: &str| {
            if above.contains(r) {
                ups.len()
            } else if below.contains(r) {
                downs.len()
            } else {
                0
            }
        };
        if mixed
            || (kind == "or-junction" && pick("step") > 1)
            || (kind == "and-junction" && pick("transition") > 1)
        {
            issue(out, "grafcet-junction", id);
        }
    }
    let duplicates = |out: &mut HashSet<String>,
                      list: Vec<&&Value>,
                      name: &dyn Fn(&Value) -> String,
                      code: &str| {
        let mut groups: HashMap<String, Vec<&str>> = HashMap::new();
        for node in list {
            let value = name(node);
            if !value.is_empty() {
                groups.entry(value).or_default().push(text(&node["id"]));
            }
        }
        for ids in groups.values().filter(|ids| ids.len() > 1) {
            for id in ids {
                issue(out, code, id);
            }
        }
    };
    let label = |n: &Value| trim(text(&n["label"])).to_owned();
    duplicates(
        out,
        grafcet
            .iter()
            .filter(|n| grafcet_role(p, n) == Some("step"))
            .collect(),
        &label,
        "grafcet-step-name",
    );
    duplicates(
        out,
        grafcet
            .iter()
            .filter(|n| grafcet_role(p, n) == Some("transition"))
            .collect(),
        &|n: &Value| match &n["properties"]["grafcet:number"] {
            Value::Null => String::new(),
            v => trim(&js_string(v)).to_owned(),
        },
        "grafcet-transition-number",
    );
    duplicates(
        out,
        grafcet
            .iter()
            .filter(|n| grafcet_type(n) == "partial-grafcet")
            .collect(),
        &label,
        "grafcet-partial-name",
    );
}

// ---------------------------------------------------------------- UML notation

const MAX_LINES: usize = 200;
const CLASSIFIERS: [&str; 5] = [
    "uml:class",
    "uml:interface",
    "uml:enumeration",
    "uml:data-type",
    "uml:primitive-type",
];
const RELATIONSHIPS: [&str; 7] = [
    "Association",
    "Aggregation",
    "Composition",
    "Generalization",
    "Realization",
    "Dependency",
    "Usage",
];

/// `NAME`: words of characters other than whitespace and `:()[]{}=,`, single spaces between.
fn is_name(s: &str) -> bool {
    !s.is_empty()
        && s.split(' ').all(|word| {
            !word.is_empty()
                && word
                    .chars()
                    .all(|c| !js_space(c) && !":()[]{}=,".contains(c))
        })
}
fn lines(value: &Value) -> Vec<String> {
    let Some(s) = value.as_str() else {
        return Vec::new();
    };
    s.split('\n')
        .map(|l| trim(l.strip_suffix('\r').unwrap_or(l)).to_owned())
        .filter(|l| !l.is_empty())
        .take(MAX_LINES)
        .collect()
}
/// `^(\d{1,9})(?:\s*\.\.\s*(\d{1,9}|\*))?$` or `*`.
fn multiplicity(s: &str) -> bool {
    let value = trim(s);
    if value.is_empty() {
        return false;
    }
    if value == "*" {
        return true;
    }
    let digits = |t: &str| !t.is_empty() && t.len() <= 9 && t.bytes().all(|b| b.is_ascii_digit());
    let (lower, upper) = match value.find("..") {
        None => (value, None),
        Some(i) => (
            value[..i].trim_end_matches(js_space),
            Some(value[i + 2..].trim_start_matches(js_space)),
        ),
    };
    if !digits(lower) {
        return false;
    }
    match upper {
        None => true,
        Some("*") => true,
        Some(u) if digits(u) => u.parse::<u64>().ok() >= lower.parse::<u64>().ok(),
        Some(_) => false,
    }
}
/// `static`/`abstract` keywords then an optional visibility symbol.
fn prefixes(line: &str) -> (&str, bool, bool) {
    let mut rest = line;
    let (mut is_static, mut is_abstract) = (false, false);
    loop {
        let word = if rest.starts_with("static") {
            "static"
        } else if rest.starts_with("abstract") {
            "abstract"
        } else {
            break;
        };
        let after = &rest[word.len()..];
        let trimmed = trim_start(after);
        if trimmed.len() == after.len() {
            break;
        }
        if word == "static" {
            is_static = true;
        } else {
            is_abstract = true;
        }
        rest = trimmed;
    }
    if rest.starts_with(['+', '-', '#', '~']) {
        rest = trim_start(&rest[1..]);
    }
    (rest, is_static, is_abstract)
}
fn split_top(s: &str, separator: char) -> Vec<String> {
    let mut parts = Vec::new();
    let mut depth = 0usize;
    let mut current = String::new();
    for c in s.chars() {
        if "([{<".contains(c) {
            depth += 1;
        } else if ")]}>".contains(c) {
            depth = depth.saturating_sub(1);
        } else if c == separator && depth == 0 {
            parts.push(trim(&current).to_owned());
            current.clear();
            continue;
        }
        current.push(c);
    }
    parts.push(trim(&current).to_owned());
    parts
}
/// Byte index of the first of `chars` outside `()` and `<>`.
fn find_top(s: &str, chars: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (i, c) in s.char_indices() {
        if depth == 0 && chars.contains(c) {
            return Some(i);
        }
        if "(<".contains(c) {
            depth += 1;
        } else if ")>".contains(c) {
            depth = depth.saturating_sub(1);
        }
    }
    None
}
/// Removes trailing `{…}` modifiers.
fn without_modifiers(s: &str) -> &str {
    let trimmed = trim_end(s);
    if !trimmed.ends_with('}') {
        return trimmed;
    }
    match trimmed.rfind('{') {
        Some(open) => trim_end(&trimmed[..open]),
        None => trimmed,
    }
}
/// `: Type [mult] = default` after a name; `Some((has_type, has_default))` when well formed.
fn typed_tail(s: &str) -> Option<(bool, bool)> {
    let mut rest = trim(s).to_owned();
    let mut has_default = false;
    if let Some(eq) = find_top(&rest, "=") {
        let default = trim(&rest[eq + 1..]).to_owned();
        rest = trim(&rest[..eq]).to_owned();
        if default.is_empty() {
            return None;
        }
        has_default = true;
    }
    if let Some(bracket) = find_top(&rest, "[") {
        if !rest.ends_with(']') {
            return None;
        }
        if !multiplicity(&rest[bracket + 1..rest.len() - 1]) {
            return None;
        }
        rest = trim(&rest[..bracket]).to_owned();
    }
    let mut has_type = false;
    if let Some(after) = rest.strip_prefix(':') {
        let ty = trim(after);
        if ty.is_empty() || ty.starts_with([':', '[', '=']) {
            return None;
        }
        has_type = true;
        rest.clear();
    }
    if !rest.is_empty() {
        return None;
    }
    Some((has_type, has_default))
}
fn name_and_tail(body: &str) -> bool {
    let cut = find_top(body, ":[=");
    let name = trim(match cut {
        Some(i) => &body[..i],
        None => body,
    });
    is_name(name) && typed_tail(cut.map_or("", |i| &body[i..])).is_some()
}
fn attribute(line: &str) -> bool {
    let (rest, _, is_abstract) = prefixes(trim(line));
    if is_abstract {
        return false;
    }
    let rest = match rest.strip_prefix('/') {
        Some(r) => trim_start(r),
        None => rest,
    };
    name_and_tail(without_modifiers(rest))
}
fn parameter(s: &str) -> bool {
    let mut rest = trim(s);
    for word in ["inout", "in", "out"] {
        if let Some(after) = rest.strip_prefix(word) {
            let trimmed = trim_start(after);
            if trimmed.len() != after.len() {
                rest = trimmed;
                break;
            }
        }
    }
    name_and_tail(rest)
}
fn operation(line: &str) -> bool {
    let (rest, _, _) = prefixes(trim(line));
    let body = without_modifiers(rest);
    let Some(open) = body.find('(') else {
        return false;
    };
    if !is_name(trim(&body[..open])) {
        return false;
    }
    let mut depth = 0i32;
    let mut close = None;
    for (i, c) in body[open..].char_indices() {
        if c == '(' {
            depth += 1;
        } else if c == ')' {
            depth -= 1;
            if depth == 0 {
                close = Some(open + i);
                break;
            }
        }
    }
    let Some(close) = close else {
        return false;
    };
    let inside = trim(&body[open + 1..close]);
    if !inside.is_empty() && !split_top(inside, ',').iter().all(|part| parameter(part)) {
        return false;
    }
    let after = trim(&body[close + 1..]);
    after.is_empty() || matches!(typed_tail(after), Some((true, false)))
}
fn literal(line: &str) -> bool {
    is_name(trim(line))
}
fn role(s: &str) -> bool {
    let (rest, _, _) = prefixes(trim(s));
    if rest.is_empty() {
        return false;
    }
    let rest = match rest.strip_prefix('/') {
        Some(r) => trim_start(r),
        None => rest,
    };
    is_name(rest)
}

// ---------------------------------------------------------------- UML rules

/// Parser of one compartment line (attribute, operation or literal).
type FeatureCheck = fn(&str) -> bool;

pub fn uml(doc: &Value, out: &mut HashSet<String>) {
    let empty = Vec::new();
    let nodes = doc["nodes"].as_array().unwrap_or(&empty);
    let edges = doc["edges"].as_array().unwrap_or(&empty);
    let by_id: HashMap<&str, &Value> = nodes.iter().map(|n| (text(&n["id"]), n)).collect();
    let shape = |n: &Value| text(&n["shapeId"]).to_owned();
    let uml_node = |id: &str| {
        by_id
            .get(id)
            .copied()
            .filter(|n| text(&n["shapeId"]).starts_with("uml:"))
    };
    let mut order: Vec<&str> = Vec::new();
    let mut generalizations: HashMap<&str, Vec<&str>> = HashMap::new();
    for edge in edges {
        let id = text(&edge["id"]);
        let (Some(source), Some(target)) = (
            uml_node(text(&edge["sourceNodeId"])),
            uml_node(text(&edge["targetNodeId"])),
        ) else {
            continue;
        };
        let (ss, ts) = (shape(source), shape(target));
        if ss == "uml:comment" || ts == "uml:comment" {
            if ss == "uml:comment" && ts == "uml:comment" {
                issue(out, "uml-comment-link", id);
            }
            continue;
        }
        let props = &edge["properties"];
        let value = props.get("uml:relationship");
        let relationship = value
            .and_then(Value::as_str)
            .filter(|v| RELATIONSHIPS.contains(v))
            .unwrap_or("Association");
        if value.is_some_and(|v| v.as_str() != Some(relationship)) {
            issue(out, "uml-relationship", id);
        }
        let classifiers = CLASSIFIERS.contains(&ss.as_str()) && CLASSIFIERS.contains(&ts.as_str());
        if matches!(relationship, "Association" | "Aggregation" | "Composition") && !classifiers {
            issue(out, "uml-association-end", id);
        }
        if relationship == "Generalization" {
            let (sid, tid) = (text(&source["id"]), text(&target["id"]));
            if sid == tid {
                issue(out, "uml-generalization-self", id);
            } else if !classifiers || ss != ts {
                issue(out, "uml-generalization-kind", id);
            }
            if !generalizations.contains_key(sid) {
                order.push(sid);
            }
            generalizations.entry(sid).or_default().push(tid);
        }
        if relationship == "Realization"
            && CLASSIFIERS.contains(&ss.as_str())
            && !matches!(ts.as_str(), "uml:interface" | "uml:class")
        {
            issue(out, "uml-realization-target", id);
        }
        for key in ["uml:sourceMultiplicity", "uml:targetMultiplicity"] {
            let raw = trim(text(&props[key]));
            if !raw.is_empty() && !multiplicity(raw) {
                issue(out, "uml-multiplicity", id);
            }
        }
        for key in ["uml:sourceRole", "uml:targetRole"] {
            let raw = trim(text(&props[key]));
            if !raw.is_empty() && !role(raw) {
                issue(out, "uml-role", id);
            }
        }
    }
    // Generalization hierarchies are acyclic: the first cycle found is reported once.
    let mut state: HashMap<&str, bool> = HashMap::new(); // false = visiting, true = done
    fn visit<'a>(
        id: &'a str,
        graph: &HashMap<&'a str, Vec<&'a str>>,
        state: &mut HashMap<&'a str, bool>,
    ) -> bool {
        match state.get(id) {
            Some(false) => return true,
            Some(true) => return false,
            None => {}
        }
        state.insert(id, false);
        let cyclic = graph
            .get(id)
            .is_some_and(|next| next.iter().any(|n| *n != id && visit(n, graph, state)));
        state.insert(id, true);
        cyclic
    }
    for id in &order {
        if visit(id, &generalizations, &mut state) {
            issue(out, "uml-generalization-cycle", id);
            break;
        }
    }
    let mut names: HashMap<String, &str> = HashMap::new();
    for node in nodes {
        let s = shape(node);
        if !CLASSIFIERS.contains(&s.as_str()) && s != "uml:package" {
            continue;
        }
        let id = text(&node["id"]);
        let name = trim(text(&node["label"]));
        if name.is_empty() {
            continue;
        }
        let key = format!("{}\u{0}{name}", text(&node["parentId"]));
        let element = |n: &Value, fallback: &str| match &n["properties"]["uml:elementId"] {
            Value::Null => fallback.to_owned(),
            v => js_string(v),
        };
        // As in the package: a clash is reported, otherwise this node becomes the reference.
        match names.get(&key).copied() {
            Some(other) if element(by_id[other], other) != element(node, id) => {
                issue(out, "uml-name-clash", id);
            }
            _ => {
                names.insert(key, id);
            }
        }
        let props = &node["properties"];
        let checks: [(&str, FeatureCheck); 3] = [
            ("uml:attributes", attribute),
            ("uml:operations", operation),
            ("uml:literals", literal),
        ];
        for (key, check) in checks {
            if lines(&props[key]).iter().any(|line| !check(line)) {
                issue(out, "uml-feature-syntax", id);
            }
        }
    }
}
