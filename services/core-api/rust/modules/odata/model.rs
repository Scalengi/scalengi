//! Entity model of the feed and its projection from the rows the caller may read.
//! Levels and hierarchy numbers follow `apps/web/src/shared/catalog-tree.ts`: they
//! are computed on the readable tree, never stored. Pure functions, no SQL.
use super::query::{self, Failure, Options, Outcome, PAGE_SIZE};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PropertyKind {
    Guid,
    Text,
    Int,
    Bool,
    Date,
}
impl PropertyKind {
    pub(crate) fn edm(self) -> &'static str {
        match self {
            Self::Guid => "Edm.Guid",
            Self::Text => "Edm.String",
            Self::Int => "Edm.Int32",
            Self::Bool => "Edm.Boolean",
            Self::Date => "Edm.DateTimeOffset",
        }
    }
}
#[derive(Debug)]
pub(crate) struct Property {
    pub name: &'static str,
    pub kind: PropertyKind,
    pub nullable: bool,
}
#[derive(Debug)]
pub(crate) struct Navigation {
    pub name: &'static str,
    pub target: Set,
    pub many: bool,
    pub nullable: bool,
    /// Property of the source (one) or of the target (many) holding the link.
    pub link: &'static str,
    pub partner: Option<&'static str>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Set {
    Catalogs,
    Categories,
    Diagrams,
}
impl Set {
    pub(crate) const ALL: [Set; 3] = [Set::Catalogs, Set::Categories, Set::Diagrams];
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Catalogs => "Catalogs",
            Self::Categories => "Categories",
            Self::Diagrams => "Diagrams",
        }
    }
    pub(crate) fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.name() == name)
    }
    pub(crate) fn entity(self) -> &'static EntityType {
        match self {
            Self::Catalogs => &CATALOG,
            Self::Categories => &CATEGORY,
            Self::Diagrams => &DIAGRAM,
        }
    }
}
#[derive(Debug)]
pub(crate) struct EntityType {
    pub name: &'static str,
    pub properties: &'static [Property],
    pub navigation: &'static [Navigation],
}

const fn p(name: &'static str, kind: PropertyKind, nullable: bool) -> Property {
    Property {
        name,
        kind,
        nullable,
    }
}
use PropertyKind::{Bool, Date, Guid, Int, Text};
pub(crate) static CATALOG: EntityType = EntityType {
    name: "Catalog",
    properties: &[
        p("id", Guid, false),
        p("name", Text, false),
        p("description", Text, false),
        p("showNumbering", Bool, false),
        p("level1Label", Text, true),
        p("level2Label", Text, true),
        p("level3Label", Text, true),
        p("level4Label", Text, true),
        p("level5Label", Text, true),
        p("diagramCount", Int, false),
    ],
    navigation: &[
        Navigation {
            name: "Categories",
            target: Set::Categories,
            many: true,
            nullable: false,
            link: "catalogId",
            partner: Some("Catalog"),
        },
        Navigation {
            name: "Diagrams",
            target: Set::Diagrams,
            many: true,
            nullable: false,
            link: "catalogId",
            partner: Some("Catalog"),
        },
    ],
};
pub(crate) static CATEGORY: EntityType = EntityType {
    name: "Category",
    properties: &[
        p("id", Guid, false),
        p("catalogId", Guid, false),
        p("name", Text, false),
        p("description", Text, false),
        p("position", Int, false),
    ],
    navigation: &[
        Navigation {
            name: "Catalog",
            target: Set::Catalogs,
            many: false,
            nullable: false,
            link: "catalogId",
            partner: Some("Categories"),
        },
        Navigation {
            name: "Diagrams",
            target: Set::Diagrams,
            many: true,
            nullable: false,
            link: "categoryId",
            partner: Some("Category"),
        },
    ],
};
pub(crate) static DIAGRAM: EntityType = EntityType {
    name: "Diagram",
    properties: &[
        p("id", Guid, false),
        p("catalogId", Guid, false),
        p("categoryId", Guid, true),
        p("parentId", Guid, true),
        p("level", Int, false),
        p("levelLabel", Text, true),
        p("hierarchyNumber", Text, true),
        p("position", Int, false),
        p("name", Text, false),
        p("description", Text, false),
        p("status", Text, false),
        p("publicationStatus", Text, false),
        p("publishedVersion", Int, true),
        p("publishedAt", Date, true),
        p("updatedAt", Date, false),
    ],
    navigation: &[
        Navigation {
            name: "Catalog",
            target: Set::Catalogs,
            many: false,
            nullable: false,
            link: "catalogId",
            partner: Some("Diagrams"),
        },
        Navigation {
            name: "Category",
            target: Set::Categories,
            many: false,
            nullable: true,
            link: "categoryId",
            partner: Some("Diagrams"),
        },
        Navigation {
            name: "Parent",
            target: Set::Diagrams,
            many: false,
            nullable: true,
            link: "parentId",
            partner: Some("Children"),
        },
        Navigation {
            name: "Children",
            target: Set::Diagrams,
            many: true,
            nullable: false,
            link: "parentId",
            partner: Some("Parent"),
        },
    ],
};

type Row = Map<String, Value>;

fn object(v: Value) -> Row {
    match v {
        Value::Object(map) => map,
        _ => Row::new(),
    }
}
fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}
fn int(v: &Value, key: &str) -> i64 {
    v[key].as_i64().unwrap_or_default()
}

/// Readable rows of one request, already projected into feed entities.
#[derive(Debug, Default)]
pub(crate) struct Feed {
    catalogs: Vec<Row>,
    categories: Vec<Row>,
    /// In tree order: catalog, then depth-first along rows and sibling order.
    diagrams: Vec<Row>,
}

/// One catalog's readable diagrams as the database returns them.
struct Node {
    row: Value,
    id: String,
}

/// `[2]` → `2.0`, `[2, 1, 3]` → `2.1.3` (APQC hierarchy identifier).
pub(crate) fn hierarchy_number(path: &[usize]) -> String {
    match path {
        [single] => format!("{single}.0"),
        _ => path
            .iter()
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join("."),
    }
}

impl Feed {
    /// `catalogs`: readable catalogs (id, name, description, showNumbering, levelLabels);
    /// `categories`: visible rows (id, catalogId, name, description, position), in row order;
    /// `diagrams`: readable diagrams (id, catalogId, categoryId, parentId, position, name,
    /// description, status, updatedAt). Hidden diagrams are absent: they never count.
    pub(crate) fn build(
        catalogs: Vec<Value>,
        categories: Vec<Value>,
        diagrams: Vec<Value>,
    ) -> Self {
        let mut by_catalog: HashMap<String, Vec<Node>> = HashMap::new();
        for row in diagrams {
            let id = text(&row, "id");
            by_catalog
                .entry(text(&row, "catalogId"))
                .or_default()
                .push(Node { row, id });
        }
        let mut rows_of: HashMap<String, Vec<String>> = HashMap::new();
        for c in &categories {
            rows_of
                .entry(text(c, "catalogId"))
                .or_default()
                .push(text(c, "id"));
        }
        let mut feed = Feed {
            categories: categories
                .into_iter()
                .map(|c| {
                    object(json!({
                        "id": c["id"], "catalogId": c["catalogId"], "name": c["name"],
                        "description": c["description"], "position": c["position"],
                    }))
                })
                .collect(),
            ..Self::default()
        };
        for catalog in catalogs {
            let id = text(&catalog, "id");
            let labels: Vec<Option<String>> = (0..5)
                .map(|i| {
                    catalog["levelLabels"][i]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                })
                .collect();
            let numbering = catalog["showNumbering"] == true;
            let nodes = by_catalog.remove(&id).unwrap_or_default();
            let count = nodes.len();
            let rows = rows_of.remove(&id).unwrap_or_default();
            feed.diagrams.extend(tree(nodes, &rows, &labels, numbering));
            let mut entity = object(json!({
                "id": catalog["id"], "name": catalog["name"], "description": catalog["description"],
                "showNumbering": numbering, "diagramCount": count,
            }));
            for (i, label) in labels.into_iter().enumerate() {
                entity.insert(format!("level{}Label", i + 1), json!(label));
            }
            feed.catalogs.push(entity);
        }
        feed
    }

    /// The numbers of the whole hierarchy replace those of the readable tree.
    pub(crate) fn renumber(&mut self, numbers: &HashMap<String, String>) {
        for row in &mut self.diagrams {
            if row.get("hierarchyNumber").is_some_and(|n| !n.is_null())
                && let Some(n) = row["id"].as_str().and_then(|k| numbers.get(k))
            {
                row.insert("hierarchyNumber".into(), json!(n));
            }
        }
    }

    pub(crate) fn rows(&self, set: Set) -> &[Row] {
        match set {
            Set::Catalogs => &self.catalogs,
            Set::Categories => &self.categories,
            Set::Diagrams => &self.diagrams,
        }
    }

    pub(crate) fn find(&self, set: Set, key: &str) -> Option<&Row> {
        self.rows(set).iter().find(|r| r["id"] == key)
    }

    /// Targets of a navigation property from one entity, in the target set's order.
    pub(crate) fn follow<'a>(&'a self, source: &Row, navigation: &Navigation) -> Vec<&'a Row> {
        let targets = self.rows(navigation.target);
        if navigation.many {
            let key = &source["id"];
            targets
                .iter()
                .filter(|t| &t[navigation.link] == key)
                .collect()
        } else {
            match source.get(navigation.link) {
                Some(Value::String(key)) => targets.iter().filter(|t| t["id"] == *key).collect(),
                _ => vec![],
            }
        }
    }
}

/// Tree of one catalog: rows in order, then diagrams without a readable parent,
/// depth-first; a parent the caller cannot read is absent, so the child shows at the top.
fn tree(nodes: Vec<Node>, rows: &[String], labels: &[Option<String>], numbering: bool) -> Vec<Row> {
    let ids: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let parent_of = |n: &Node| -> Option<String> {
        n.row["parentId"]
            .as_str()
            .filter(|p| *p != n.id && ids.contains(p))
            .map(str::to_owned)
    };
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    let mut roots = Vec::new();
    for (i, n) in nodes.iter().enumerate() {
        match parent_of(n) {
            Some(parent) => children.entry(parent).or_default().push(i),
            None => roots.push(i),
        }
    }
    let name = |i: usize| text(&nodes[i].row, "name").to_lowercase();
    let by_order = |a: &usize, b: &usize| {
        int(&nodes[*a].row, "position")
            .cmp(&int(&nodes[*b].row, "position"))
            .then_with(|| name(*a).cmp(&name(*b)))
            .then_with(|| nodes[*a].id.cmp(&nodes[*b].id))
    };
    for list in children.values_mut() {
        list.sort_by(by_order);
    }
    let known: HashSet<&str> = rows.iter().map(String::as_str).collect();
    let row_of = |i: usize| {
        nodes[i].row["categoryId"]
            .as_str()
            .filter(|c| known.contains(c))
            .map(str::to_owned)
    };
    let mut ordered_roots = Vec::new();
    for row in rows.iter().map(|r| Some(r.clone())).chain([None]) {
        let mut in_row: Vec<usize> = roots
            .iter()
            .copied()
            .filter(|i| row_of(*i) == row)
            .collect();
        in_row.sort_by(|a, b| {
            int(&nodes[*a].row, "position")
                .cmp(&int(&nodes[*b].row, "position"))
                .then_with(|| {
                    children
                        .contains_key(&nodes[*b].id)
                        .cmp(&children.contains_key(&nodes[*a].id))
                })
                .then_with(|| by_order(a, b))
        });
        ordered_roots.extend(in_row);
    }
    let mut out = Vec::with_capacity(nodes.len());
    let mut seen = HashSet::new();
    let mut stack: Vec<(usize, Vec<usize>)> = ordered_roots
        .iter()
        .enumerate()
        .rev()
        .map(|(k, i)| (*i, vec![k + 1]))
        .collect();
    let emit = |i: usize, path: Option<&[usize]>, out: &mut Vec<Row>| {
        let n = &nodes[i];
        let depth = path.map_or(1, <[usize]>::len);
        let parent = parent_of(n);
        out.push(object(json!({
            "id": n.row["id"], "catalogId": n.row["catalogId"], "categoryId": n.row["categoryId"],
            "parentId": parent, "level": depth,
            "levelLabel": labels.get(depth - 1).cloned().flatten(),
            "hierarchyNumber": path.filter(|_| numbering).map(hierarchy_number),
            "position": n.row["position"], "name": n.row["name"], "description": n.row["description"],
            "status": n.row["status"], "publicationStatus": n.row["publicationStatus"],
            "publishedVersion": n.row["publishedVersion"], "publishedAt": n.row["publishedAt"],
            "updatedAt": n.row["updatedAt"],
        })));
    };
    while let Some((i, path)) = stack.pop() {
        if !seen.insert(i) {
            continue;
        }
        emit(i, Some(&path), &mut out);
        if let Some(list) = children.get(&nodes[i].id) {
            for (k, child) in list.iter().enumerate().rev() {
                let mut next = path.clone();
                next.push(k + 1);
                stack.push((*child, next));
            }
        }
    }
    // A cycle among readable diagrams cannot be stored; should one appear, keep its rows.
    for i in 0..nodes.len() {
        if seen.insert(i) {
            emit(i, None, &mut out);
        }
    }
    out
}

/// A collection answer before serialization: rows of the page and the paging state.
pub(crate) struct Page<'a> {
    pub rows: Vec<&'a Row>,
    pub count: usize,
    /// `$skiptoken` of the next server page, when one remains.
    pub next: Option<usize>,
}

/// Filter, order and page rows already limited to what the caller may read.
pub(crate) fn page<'a>(rows: Vec<&'a Row>, options: &Options) -> Page<'a> {
    let mut rows: Vec<&Row> = match &options.filter {
        Some(filter) => rows
            .into_iter()
            .filter(|r| query::matches(filter, r))
            .collect(),
        None => rows,
    };
    if !options.orderby.is_empty() {
        rows.sort_by(|a, b| {
            options
                .orderby
                .iter()
                .map(|(name, descending)| {
                    let o = query::order(&a[name.as_str()], &b[name.as_str()]);
                    if *descending { o.reverse() } else { o }
                })
                .find(|o| o.is_ne())
                .unwrap_or_else(|| query::order(&a["id"], &b["id"]))
        });
    }
    let count = rows.len();
    let start = options.skip.saturating_add(options.skiptoken);
    let wanted = options
        .top
        .map_or(usize::MAX, |top| top.saturating_sub(options.skiptoken));
    let size = wanted.min(options.maxpagesize.unwrap_or(PAGE_SIZE).min(PAGE_SIZE));
    let selected: Vec<&Row> = rows.into_iter().skip(start).take(size).collect();
    let consumed = options.skiptoken + selected.len();
    let more = start + selected.len() < count && wanted > selected.len();
    Page {
        rows: selected,
        count,
        next: more.then_some(consumed),
    }
}

/// One entity as returned: selected properties and expanded navigation.
pub(crate) fn shape(feed: &Feed, entity: &EntityType, row: &Row, options: &Options) -> Value {
    let mut out = match &options.select {
        None => row.clone(),
        Some(names) => names
            .iter()
            .map(|n| (n.clone(), row.get(n).cloned().unwrap_or(Value::Null)))
            .collect(),
    };
    for name in &options.expand {
        if let Some(navigation) = entity.navigation.iter().find(|n| n.name == name) {
            let targets = feed.follow(row, navigation);
            let value = if navigation.many {
                Value::Array(
                    targets
                        .into_iter()
                        .map(|t| Value::Object(t.clone()))
                        .collect(),
                )
            } else {
                targets
                    .first()
                    .map_or(Value::Null, |t| Value::Object((*t).clone()))
            };
            out.insert(name.clone(), value);
        }
    }
    Value::Object(out)
}

/// Fragment after `$metadata#` describing the payload (OData JSON, context URL).
pub(crate) fn context(set: Set, options: &Options, single: bool) -> String {
    let mut parts: Vec<String> = options.select.clone().unwrap_or_default();
    parts.extend(options.expand.iter().map(|n| format!("{n}()")));
    let mut out = set.name().to_owned();
    if options.select.is_some() || !options.expand.is_empty() {
        out.push('(');
        out.push_str(&parts.join(","));
        out.push(')');
    }
    if single {
        out.push_str("/$entity");
    }
    out
}

pub(crate) fn require_key(key: &str) -> Outcome<String> {
    let trimmed = key.trim_matches('\'');
    match uuid::Uuid::parse_str(trimmed) {
        Ok(id) if trimmed.len() == 36 => Ok(id.to_string()),
        _ => Err(Failure::new(
            400,
            "ODATA_INVALID_KEY",
            "Keys are identifiers (Edm.Guid)",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        DIAGRAM, Feed, Options, PAGE_SIZE, Row, Set, Value, context, hierarchy_number, json,
        object, page, require_key, shape,
    };

    const CATALOG_ID: &str = "00000000-0000-4000-8000-0000000000c1";
    const ROW_A: &str = "00000000-0000-4000-8000-0000000000a1";
    const ROW_B: &str = "00000000-0000-4000-8000-0000000000a2";
    fn diagram(
        n: u8,
        parent: Option<u8>,
        category: Option<&str>,
        position: i64,
        name: &str,
    ) -> Value {
        json!({
            "id": format!("00000000-0000-4000-8000-0000000000{n:02}"),
            "catalogId": CATALOG_ID, "categoryId": category,
            "parentId": parent.map(|p| format!("00000000-0000-4000-8000-0000000000{p:02}")),
            "position": position, "name": name, "description": "", "status": "active",
            "updatedAt": "2026-12-03T10:00:00.000Z",
        })
    }
    fn feed(numbering: bool, hidden: &[u8]) -> Feed {
        let all = vec![
            diagram(10, None, Some(ROW_B), 0, "Supporter"),
            diagram(11, None, Some(ROW_A), 1, "Piloter B"),
            diagram(12, None, Some(ROW_A), 0, "Piloter A"),
            diagram(13, Some(12), Some(ROW_A), 1, "Second"),
            diagram(14, Some(12), Some(ROW_A), 0, "First"),
            diagram(15, Some(14), Some(ROW_A), 0, "Deep"),
            diagram(16, None, None, 0, "Loose"),
        ];
        let visible = all
            .into_iter()
            .filter(|d| {
                !hidden
                    .iter()
                    .any(|h| d["id"] == format!("00000000-0000-4000-8000-0000000000{h:02}"))
            })
            .collect();
        Feed::build(
            vec![
                json!({"id": CATALOG_ID, "name": "Processus", "description": "", "showNumbering": numbering, "levelLabels": ["Catégorie", "Groupe", ""]}),
            ],
            vec![
                json!({"id": ROW_A, "catalogId": CATALOG_ID, "name": "Piloter", "description": "", "position": 0}),
                json!({"id": ROW_B, "catalogId": CATALOG_ID, "name": "Supporter", "description": "", "position": 1}),
            ],
            visible,
        )
    }
    fn summary(feed: &Feed) -> Vec<(String, Value, Value, Value)> {
        feed.rows(Set::Diagrams)
            .iter()
            .map(|r| {
                (
                    r["name"].as_str().unwrap_or_default().to_owned(),
                    r["level"].clone(),
                    r["hierarchyNumber"].clone(),
                    r["levelLabel"].clone(),
                )
            })
            .collect()
    }

    #[test]
    fn tree_numbers_levels_like_the_catalog_page() {
        let f = feed(true, &[]);
        assert_eq!(
            summary(&f),
            vec![
                (
                    "Piloter A".into(),
                    json!(1),
                    json!("1.0"),
                    json!("Catégorie")
                ),
                ("First".into(), json!(2), json!("1.1"), json!("Groupe")),
                ("Deep".into(), json!(3), json!("1.1.1"), Value::Null),
                ("Second".into(), json!(2), json!("1.2"), json!("Groupe")),
                (
                    "Piloter B".into(),
                    json!(1),
                    json!("2.0"),
                    json!("Catégorie")
                ),
                (
                    "Supporter".into(),
                    json!(1),
                    json!("3.0"),
                    json!("Catégorie")
                ),
                ("Loose".into(), json!(1), json!("4.0"), json!("Catégorie")),
            ]
        );
        let catalog = &f.rows(Set::Catalogs)[0];
        assert_eq!(catalog["diagramCount"], 7);
        assert_eq!(catalog["level3Label"], Value::Null);
        assert_eq!(hierarchy_number(&[2, 1, 3]), "2.1.3");
    }

    #[test]
    fn hidden_parents_lift_children_and_never_count() {
        let f = feed(false, &[12]);
        let rows = f.rows(Set::Diagrams);
        assert_eq!(f.rows(Set::Catalogs)[0]["diagramCount"], 6);
        let first = rows.iter().find(|r| r["name"] == "First");
        assert_eq!(first.map(|r| r["parentId"].clone()), Some(Value::Null));
        assert_eq!(first.map(|r| r["level"].clone()), Some(json!(1)));
        assert!(rows.iter().all(|r| r["hierarchyNumber"].is_null()));
        assert!(rows.iter().all(|r| r["name"] != "Piloter A"));
    }

    #[test]
    fn pages_follow_top_skip_and_server_size() {
        let f = feed(true, &[]);
        let rows = || f.rows(Set::Diagrams).iter().collect::<Vec<_>>();
        let options = Options {
            top: Some(3),
            skip: 1,
            count: true,
            ..Options::default()
        };
        let p = page(rows(), &options);
        assert_eq!((p.rows.len(), p.count, p.next), (3, 7, None));
        assert_eq!(p.rows[0]["name"], "First");
        let options = Options {
            orderby: vec![("name".into(), true)],
            ..Options::default()
        };
        let p = page(rows(), &options);
        assert_eq!(p.rows[0]["name"], "Supporter");
        let many: Vec<Row> = (0..1203)
            .map(|i| object(json!({"id": format!("{i:05}")})))
            .collect();
        let refs = || many.iter().collect::<Vec<_>>();
        let first = page(refs(), &Options::default());
        assert_eq!((first.rows.len(), first.next), (PAGE_SIZE, Some(PAGE_SIZE)));
        let last = page(
            refs(),
            &Options {
                skiptoken: 1000,
                ..Options::default()
            },
        );
        assert_eq!((last.rows.len(), last.next), (203, None));
        let capped = page(
            refs(),
            &Options {
                top: Some(700),
                skiptoken: 500,
                ..Options::default()
            },
        );
        assert_eq!((capped.rows.len(), capped.next), (200, None));
        let small = page(
            refs(),
            &Options {
                maxpagesize: Some(50),
                ..Options::default()
            },
        );
        assert_eq!((small.rows.len(), small.next), (50, Some(50)));
        assert_eq!(
            super::query::preferred_page_size("odata.maxpagesize=50"),
            Some(50)
        );
        assert_eq!(
            super::query::preferred_page_size("return=minimal, odata.maxpagesize=\"9000\""),
            Some(PAGE_SIZE)
        );
        assert_eq!(
            super::query::preferred_page_size("odata.maxpagesize=0"),
            None
        );
    }

    #[test]
    fn navigation_and_selection_shape_entities() {
        let f = feed(true, &[]);
        let parent = f.find(Set::Diagrams, "00000000-0000-4000-8000-000000000012");
        let parent = parent.cloned().unwrap_or_default();
        let options = Options {
            select: Some(vec!["name".into()]),
            expand: vec!["Children".into(), "Parent".into()],
            ..Options::default()
        };
        let value = shape(&f, &DIAGRAM, &parent, &options);
        assert_eq!(value["name"], "Piloter A");
        assert!(value.get("level").is_none());
        assert_eq!(value["Children"].as_array().map(Vec::len), Some(2));
        assert_eq!(value["Parent"], Value::Null);
        assert_eq!(
            context(Set::Diagrams, &options, false),
            "Diagrams(name,Children(),Parent())"
        );
        assert_eq!(
            context(Set::Catalogs, &Options::default(), true),
            "Catalogs/$entity"
        );
        assert!(require_key("'00000000-0000-4000-8000-000000000012'").is_ok());
        assert!(require_key("12").is_err());
    }
}
