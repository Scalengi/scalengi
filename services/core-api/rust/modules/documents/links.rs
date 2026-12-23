//! Links owned by occurrences, to diagrams, inventory objects or external pages; Catalogue
//! and Inventory supply current, permission-filtered target labels. An external link holds
//! its own label and address: it names nothing in Scalengi, so no right hides it.
use super::inputs::{ElementLink, ElementLinksInput, LinkTarget};
use crate::{
    domain::modeling,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json as param_json, text},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public as catalog,
        inventory::public as inventory,
    },
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;
/// External links one element can hold, within its 32 links.
const EXTERNAL_MAX: usize = 10;
/// Element links point at a diagram, an inventory object or an external page; a stored copy
/// that still holds a catalog link, from an early version, ignores it.
fn supported(link: &Value) -> bool {
    link["targetType"] == "process" || link["targetType"] == "inventory" || external(link)
}
fn external(link: &Value) -> bool {
    link["targetType"] == "external"
}
/// A web address a reader can open safely: HTTP(S) with a host, no credentials, and no
/// space or control character.
fn web_address(value: &str) -> bool {
    value.len() <= 2000
        && !value.chars().any(|c| c.is_whitespace() || c.is_control())
        && reqwest::Url::parse(value).is_ok_and(|url| {
            ["http", "https"].contains(&url.scheme())
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
        })
}
/// `label` and `url` belong to external links, which need both and aim at no element.
fn valid_external_fields(link: &ElementLink) -> bool {
    if link.target_type != LinkTarget::External {
        return link.label.is_none() && link.url.is_none();
    }
    link.target_element_id.is_none()
        && link.label.as_deref().is_some_and(|label| {
            !label.trim().is_empty()
                && label.chars().count() <= 120
                && !label.chars().any(char::is_control)
        })
        && link.url.as_deref().is_some_and(web_address)
}
fn object_ids(links: &[Value]) -> Vec<Uuid> {
    links
        .iter()
        .filter(|l| l["targetType"] == "inventory")
        .filter_map(|l| l["targetId"].as_str().and_then(|v| Uuid::parse_str(v).ok()))
        .collect()
}
/// Fields a stored link may lack.
const OPTIONAL: [&str; 3] = ["targetElementId", "label", "url"];
/// Stored rows return `null` for what a link does not hold (no aimed element, no external
/// address); the contracts and the frozen copies leave the field out instead.
fn without_nulls(mut rows: Vec<Value>) -> Vec<Value> {
    for row in &mut rows {
        if let Some(fields) = row.as_object_mut() {
            for field in OPTIONAL {
                if fields.get(field).is_some_and(Value::is_null) {
                    fields.remove(field);
                }
            }
        }
    }
    rows
}
/// Current labels of the target elements named by diagram links, keyed
/// `<process>:<element>`. Only elements of diagrams the actor can read are looked up.
async fn target_elements(
    tx: &mut Tx,
    a: &Actor,
    links: &[&Value],
) -> Result<HashMap<String, String>> {
    let mut labels = HashMap::new();
    for link in links {
        let (Some(process), Some(element)) =
            (link["targetId"].as_str(), link["targetElementId"].as_str())
        else {
            continue;
        };
        let Ok(process) = Uuid::parse_str(process) else {
            continue;
        };
        if let Some(row) = db::rows(
            tx,
            "SELECT left(coalesce(nullif(label,''),semantic_type,type),120) AS label \
             FROM modeling_elements \
             WHERE org_id=$1 AND document_id=$2 AND id=$3",
            &[id(a.org), id(process), text(element)],
        )
        .await?
        .into_iter()
        .next()
        {
            labels.insert(
                format!("{process}:{element}"),
                row["label"].as_str().unwrap_or_default().to_owned(),
            );
        }
    }
    Ok(labels)
}
/// Readable targets keyed `<type>:<id>`: processes, then inventory objects. External links
/// have no target to resolve.
async fn resolve_targets(
    tx: &mut Tx,
    a: &Actor,
    links: &[Value],
) -> Result<HashMap<String, Value>> {
    let links = links
        .iter()
        .filter(|l| !external(l))
        .cloned()
        .collect::<Vec<_>>();
    let mut targets = catalog::resolve_link_targets(tx, a, &links).await?;
    targets.extend(inventory::resolve_link_targets(tx, a, object_ids(&links)).await?);
    Ok(targets)
}
pub(crate) async fn link_revision(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    let rows = db::rows(
        tx,
        "SELECT revision FROM modeling_link_heads WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(rows
        .first()
        .map(|r| r["revision"].clone())
        .unwrap_or(json!(0)))
}
pub(crate) async fn link_snapshot(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    Ok(json!(without_nulls(
        db::rows(
            tx,
            "SELECT element_id AS \"elementId\",target_type AS \"targetType\",\
             target_id AS \"targetId\",target_element_id AS \"targetElementId\",\
             external_label AS label,external_url AS url \
             FROM modeling_process_links \
             WHERE org_id=$1 AND process_id=$2 \
             ORDER BY element_id,target_type,external_label,target_id",
            &[id(a.org), id(process)]
        )
        .await?
    )))
}
/// Resolved inventory objects the diagram's catalogue leaves out: another inventory, or an
/// object its scope does not keep. Nothing without a scope.
async fn out_of_scope(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    targets: &HashMap<String, Value>,
) -> Result<HashSet<Uuid>> {
    let Some(allowed) = catalog::inventory_scope(tx, a, process).await? else {
        return Ok(HashSet::new());
    };
    let ids = targets
        .values()
        .filter(|t| t["targetType"] == "inventory")
        .map(|t| auth::uuid(&t["targetId"]))
        .collect::<Result<Vec<_>>>()?;
    let kept = inventory::in_scope(tx, a, ids.clone(), &allowed).await?;
    Ok(ids.into_iter().filter(|i| !kept.contains(i)).collect())
}
/// Links shown on the diagram `process`, with the count hidden by missing rights. Links
/// to an object its catalogue leaves out are neither shown nor counted: they
/// stay stored and come back if the catalogue allows that object again. Without a
/// diagram (restore checks), every inventory counts.
pub(crate) async fn visible_links(
    tx: &mut Tx,
    a: &Actor,
    links: &Value,
    process: Option<Uuid>,
) -> Result<(Vec<Value>, usize)> {
    let all = links
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .filter(|l| supported(l))
        .cloned()
        .collect::<Vec<_>>();
    let targets = resolve_targets(tx, a, &all).await?;
    let key = |v: &Value| {
        Some(format!(
            "{}:{}",
            v["targetType"].as_str()?,
            v["targetId"].as_str()?
        ))
    };
    let left_out = match process {
        Some(process) => out_of_scope(tx, a, process, &targets).await?,
        None => HashSet::new(),
    };
    let all = all
        .into_iter()
        .filter(|v| {
            v["targetType"] != "inventory"
                || auth::uuid(&v["targetId"]).is_ok_and(|i| !left_out.contains(&i))
        })
        .collect::<Vec<_>>();
    let readable = all
        .iter()
        .filter(|v| external(v) || key(v).is_some_and(|k| targets.contains_key(&k)))
        .collect::<Vec<_>>();
    let elements = target_elements(tx, a, &readable).await?;
    let visible = readable
        .iter()
        .filter_map(|v| {
            if external(v) {
                return Some((*v).clone());
            }
            targets.get(&key(v)?).map(|t| {
                let mut row = t.clone();
                if v.get("elementId").is_some() {
                    row["elementId"] = v["elementId"].clone();
                }
                if v["targetType"] == "process"
                    && let Some(element) = v["targetElementId"].as_str()
                {
                    row["targetElementId"] = json!(element);
                    match elements.get(&format!("{}:{element}", v["targetId"].as_str()?)) {
                        Some(label) => row["targetElementLabel"] = json!(label),
                        None => row["targetElementMissing"] = json!(true),
                    }
                }
                Some(row)
            })?
        })
        .collect::<Vec<_>>();
    let unavailable = all.len() - visible.len();
    Ok((visible, unavailable))
}
pub(crate) async fn element_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    element: &str,
) -> Result<Value> {
    let (_, editable) = catalog::process_access(tx, a, process, false).await?;
    // A reader of the published version reads its frozen links.
    if let super::reading::Reading::Copy(copy) = super::reading::reading(tx, a, process).await? {
        return copy_links(tx, a, process, &copy, element).await;
    }
    db::one(
        tx,
        "SELECT id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    let all = json!(without_nulls(
        db::rows(
            tx,
            "SELECT target_type AS \"targetType\",target_id AS \"targetId\",\
             target_element_id AS \"targetElementId\",\
             external_label AS label,external_url AS url \
             FROM modeling_process_links \
             WHERE org_id=$1 AND process_id=$2 AND element_id=$3 \
             ORDER BY target_type,external_label,target_id",
            &[id(a.org), id(process), text(element)]
        )
        .await?
    ));
    let (links, unavailable) = visible_links(tx, a, &all, Some(process)).await?;
    Ok(
        json!({"revision":link_revision(tx,a,process).await?,"editable":editable,"links":links,"unavailable":unavailable}),
    )
}
pub(crate) async fn save_element_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    element: &str,
    input: &ElementLinksInput,
) -> Result<Value> {
    catalog::process_access(tx, a, process, true).await?;
    db::one(
        tx,
        "SELECT id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    if link_revision(tx, a, process).await? != input.revision.get() {
        return Err(Error::new(409, "LINK_CONFLICT"));
    }
    let links = &input.links;
    let mut unique = HashSet::new();
    for l in links {
        if !unique.insert((l.target_type, l.target_id)) {
            return Err(Error::invalid());
        }
        if !valid_external_fields(l) {
            return Err(Error::invalid());
        }
    }
    let externals = links
        .iter()
        .filter(|l| l.target_type == LinkTarget::External)
        .count();
    if externals > EXTERNAL_MAX {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    let rows = links
        .iter()
        .map(|l| {
            let mut row = json!(l);
            row["elementId"] = json!(element);
            row
        })
        .collect::<Vec<_>>();
    let targets = resolve_targets(tx, a, &rows).await?;
    if targets.len() + externals != links.len() {
        return Err(Error::new(403, "LINK_TARGET_UNAVAILABLE"));
    }
    // Only the objects the diagram's catalogue lets through may be linked.
    if !out_of_scope(tx, a, process, &targets).await?.is_empty() {
        return Err(Error::new(403, "LINK_TARGET_UNAVAILABLE"));
    }
    // A diagram link may name one element of its readable target.
    for l in links {
        let Some(element) = l.target_element_id.as_deref() else {
            continue;
        };
        if l.target_type != LinkTarget::Process || !modeling::identifier(element) {
            return Err(Error::invalid());
        }
        if db::rows(
            tx,
            "SELECT id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
            &[id(a.org), id(l.target_id), text(element)],
        )
        .await?
        .is_empty()
        {
            return Err(Error::new(409, "LINK_TARGET_ELEMENT_UNAVAILABLE"));
        }
    }
    // A caller cannot erase links hidden by a target revocation through a partial visible list.
    let current = element_links(tx, a, process, element).await?;
    if current["unavailable"].as_u64().unwrap_or(1) > 0 {
        return Err(Error::new(409, "LINK_TARGET_UNAVAILABLE"));
    }
    let count = db::one(
        tx,
        "SELECT count(*)::int AS n \
         FROM modeling_process_links \
         WHERE org_id=$1 AND process_id=$2 AND element_id<>$3",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    if count["n"].as_u64().unwrap_or(10000) + links.len() as u64 > 10000 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    // Links to objects the catalogue leaves out are not shown, so they are kept.
    let stored = db::rows(
        tx,
        "SELECT target_id AS \"targetId\",target_type AS \"targetType\" \
         FROM modeling_process_links \
         WHERE org_id=$1 AND process_id=$2 AND element_id=$3 AND target_type='inventory'",
        &[id(a.org), id(process), text(element)],
    )
    .await?;
    let stored = inventory::resolve_link_targets(tx, a, object_ids(&stored)).await?;
    let hidden = out_of_scope(tx, a, process, &stored).await?;
    db::execute(
        tx,
        "DELETE FROM modeling_process_links \
         WHERE org_id=$1 AND process_id=$2 AND element_id=$3 \
         AND NOT (target_type='inventory' AND target_id=ANY($4::uuid[]))",
        &[
            id(a.org),
            id(process),
            text(element),
            Param::Ids(hidden.into_iter().collect()),
        ],
    )
    .await?;
    insert_links(tx, a, process, &json!(rows)).await?;
    bump_links(tx, a, process).await?;
    auth::audit_detail(
        tx,
        a,
        "document.links.updated",
        process,
        None,
        json!({"element":element}),
    )
    .await?;
    element_links(tx, a, process, element).await
}
async fn insert_links(tx: &mut Tx, a: &Actor, process: Uuid, links: &Value) -> Result<()> {
    db::execute(
        tx,
        "INSERT INTO modeling_process_links(org_id,process_id,element_id,target_type,\
         target_id,target_process_id,target_object_id,target_element_id,\
         external_label,external_url) \
         SELECT $1,$2,r.\"elementId\",r.\"targetType\",r.\"targetId\",\
         CASE WHEN r.\"targetType\"='process' THEN r.\"targetId\" END,\
         CASE WHEN r.\"targetType\"='inventory' THEN r.\"targetId\" END,\
         CASE WHEN r.\"targetType\"='process' THEN r.\"targetElementId\" END,\
         CASE WHEN r.\"targetType\"='external' THEN btrim(r.label) END,\
         CASE WHEN r.\"targetType\"='external' THEN r.url END \
         FROM jsonb_to_recordset($3::jsonb) AS r(\"elementId\" text,\"targetType\" text,\
         \"targetId\" uuid,\"targetElementId\" text,label text,url text)",
        &[id(a.org), id(process), param_json(links)],
    )
    .await?;
    Ok(())
}
async fn bump_links(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<()> {
    db::execute(
        tx,
        "INSERT INTO modeling_link_heads(org_id,process_id,revision) \
         VALUES($1,$2,1) \
         ON CONFLICT(org_id,process_id) \
         DO UPDATE SET revision=modeling_link_heads.revision+1",
        &[id(a.org), id(process)],
    )
    .await?;
    Ok(())
}
/// Links of a version that a restore brings back: an inventory object deleted since the
/// version is gone for good, so its links are dropped instead of blocking the restore.
/// A former catalog link is never brought back.
pub(crate) async fn restorable_links(tx: &mut Tx, a: &Actor, links: &Value) -> Result<Value> {
    let all = links.as_array().ok_or_else(Error::internal)?;
    let existing = inventory::existing_objects(tx, a, object_ids(all)).await?;
    Ok(json!(
        all.iter()
            .filter(|l| supported(l))
            .filter(|l| {
                l["targetType"] != "inventory"
                    || existing
                        .iter()
                        .any(|e| Some(e.as_str()) == l["targetId"].as_str())
            })
            .cloned()
            .collect::<Vec<_>>()
    ))
}
fn link_key(l: &Value) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}",
        l["elementId"].as_str().unwrap_or(""),
        l["targetType"].as_str().unwrap_or(""),
        l["targetId"].as_str().unwrap_or(""),
        l["targetElementId"].as_str().unwrap_or(""),
        l["url"].as_str().unwrap_or(""),
        l["label"].as_str().unwrap_or("")
    )
}
/// Links of a copy whose target the actor cannot reach and that the
/// work in progress does not hold already. A link to a target the actor does not read but
/// that stays in place is not an obstacle to restoring.
pub(crate) async fn unreachable_new_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    links: &Value,
) -> Result<usize> {
    let all = links.as_array().ok_or_else(Error::internal)?;
    let targets = resolve_targets(tx, a, all).await?;
    let current = link_snapshot(tx, a, process).await?;
    let held = current
        .as_array()
        .into_iter()
        .flatten()
        .map(link_key)
        .collect::<std::collections::HashSet<_>>();
    Ok(all
        .iter()
        .filter(|l| !external(l))
        .filter(|l| {
            !targets.contains_key(&format!(
                "{}:{}",
                l["targetType"].as_str().unwrap_or(""),
                l["targetId"].as_str().unwrap_or("")
            )) && !held.contains(&link_key(l))
        })
        .count())
}
/// How many links a restore adds or removes.
pub(crate) async fn changed_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    links: &Value,
) -> Result<usize> {
    let copy = links
        .as_array()
        .into_iter()
        .flatten()
        .map(link_key)
        .collect::<std::collections::HashSet<_>>();
    let current = link_snapshot(tx, a, process)
        .await?
        .as_array()
        .into_iter()
        .flatten()
        .map(link_key)
        .collect::<std::collections::HashSet<_>>();
    Ok(copy.symmetric_difference(&current).count())
}
pub(crate) async fn restore_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    links: &Value,
) -> Result<()> {
    let links = &restorable_links(tx, a, links).await?;
    if unreachable_new_links(tx, a, process, links).await? > 0 {
        return Err(Error::new(409, "LINK_TARGET_UNAVAILABLE"));
    }
    db::execute(
        tx,
        "DELETE FROM modeling_process_links WHERE org_id=$1 AND process_id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    insert_links(tx, a, process, links).await?;
    bump_links(tx, a, process).await
}

pub(crate) async fn version_element_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    element: &str,
) -> Result<Value> {
    super::reviews::history_access(tx, a, process, Some(version)).await?;
    let copy = db::one(
        tx,
        "SELECT links,link_revision AS \"linkRevision\" \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3 AND removed_at IS NULL \
         AND (published_at IS NOT NULL OR status='review')",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    copy_links(tx, a, process, &copy, element).await
}
/// The links of an element in a frozen copy, filtered by the actor's rights.
pub(super) async fn copy_links(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    copy: &Value,
    element: &str,
) -> Result<Value> {
    let links = json!(
        copy["links"]
            .as_array()
            .ok_or_else(Error::internal)?
            .iter()
            .filter(|l| l["elementId"] == element)
            .map(|l| {
                let mut link = json!({"targetType":l["targetType"],"targetId":l["targetId"]});
                for field in OPTIONAL {
                    if let Some(value) = l.get(field) {
                        link[field] = value.clone();
                    }
                }
                link
            })
            .collect::<Vec<_>>()
    );
    let (visible, unavailable) = visible_links(tx, a, &links, Some(process)).await?;
    Ok(
        json!({"revision":copy["linkRevision"],"editable":false,"links":visible,"unavailable":unavailable}),
    )
}

/// Diagrams holding links to the target that the actor may read, as a CTE the row query
/// filters on (`l.process_id IN (SELECT process_id FROM readable)`). Materialized so the
/// right is checked once per diagram: inlined, the planner may check it once per pair of
/// link and element, which takes seconds when one diagram holds hundreds of links.
macro_rules! readable_sources {
    ($target:literal) => {
        concat!(
            "WITH readable AS MATERIALIZED (SELECT d.process_id \
             FROM (SELECT DISTINCT process_id FROM modeling_process_links \
             WHERE org_id=$1 AND ",
            $target,
            "=$2) d \
             WHERE scalengi_can_read_process($1,d.process_id,$3)) "
        )
    };
}
/// Rows shared by the occurrence queries: a link, its source diagram and its element.
macro_rules! occurrence_rows {
    () => {
        " \
         FROM modeling_process_links l \
         JOIN processes p ON p.org_id=l.org_id AND p.id=l.process_id \
         JOIN modeling_elements e ON e.org_id=l.org_id AND e.document_id=l.process_id \
         AND e.id=l.element_id \
         WHERE l.org_id=$1 AND l.target_object_id=$2"
    };
}
/// Rows shared by the parent queries: links of other diagrams pointing at this one.
macro_rules! source_rows {
    () => {
        " \
         FROM modeling_process_links l \
         JOIN processes p ON p.org_id=l.org_id AND p.id=l.process_id \
         JOIN modeling_elements e ON e.org_id=l.org_id AND e.document_id=l.process_id \
         AND e.id=l.element_id \
         WHERE l.org_id=$1 AND l.target_process_id=$2 AND l.process_id<>$2"
    };
}
/// Count of links whose source diagram stays hidden: every link without `process.read`
/// (role ceiling, ADR 0032), otherwise those the resource rights do not open.
fn hidden_links(a: &Actor, counts: &Value) -> i64 {
    let total = counts["total"].as_i64().unwrap_or(0);
    let readable = counts["readable"].as_i64().unwrap_or(0);
    if a.can("process.read") {
        total - readable
    } else {
        total
    }
}

/// Links of other diagrams, as the caller reads those diagrams. For a
/// diagram read as a published copy, only the links of that copy stay, under its name and
/// its element labels; the others are counted with the hidden ones.
async fn veil_sources(
    tx: &mut Tx,
    a: &Actor,
    rows: Vec<Value>,
    target_type: &str,
    target: Uuid,
) -> Result<(Vec<Value>, i64)> {
    use super::reading::Shown;
    let target = target.to_string();
    let mut known: HashMap<Uuid, Shown> = HashMap::new();
    let mut kept = Vec::with_capacity(rows.len());
    let mut veiled = 0;
    for mut row in rows {
        let source = auth::uuid(&row["processId"])?;
        if let std::collections::hash_map::Entry::Vacant(entry) = known.entry(source) {
            entry.insert(super::reading::shown(tx, a, source).await?);
        }
        match known.get(&source) {
            Some(Shown::Current) | None => kept.push(row),
            Some(Shown::Nothing) => veiled += 1,
            Some(shown @ Shown::Copy { name, links, .. }) => {
                let element = row["elementId"].as_str().unwrap_or_default().to_owned();
                let link = links.iter().find(|link| {
                    link["elementId"] == element.as_str()
                        && link["targetType"] == target_type
                        && link["targetId"] == target.as_str()
                });
                match (link, shown.label(&element)) {
                    (Some(link), Some(label)) => {
                        row["processName"] = name.clone();
                        row["elementLabel"] = label;
                        if let Some(fields) = row.as_object_mut() {
                            match link.get("targetElementId") {
                                Some(aimed) if fields.contains_key("targetElementId") => {
                                    fields.insert("targetElementId".into(), aimed.clone());
                                }
                                _ => {
                                    fields.remove("targetElementId");
                                }
                            }
                        }
                        kept.push(row);
                    }
                    _ => veiled += 1,
                }
            }
        }
    }
    Ok((kept, veiled))
}

/// Diagram elements that point at an inventory object, in the processes the actor can read.
/// Elements of other processes are only counted. Rights are applied in SQL before LIMIT
/// (ADR 0011), so hidden links never take the place of readable ones.
pub(crate) async fn object_occurrences(tx: &mut Tx, a: &Actor, object: Uuid) -> Result<Value> {
    let params = [id(a.org), id(object), id(a.user)];
    let counts = db::one(
        tx,
        concat!(
            "SELECT count(*)::int AS total,\
             (count(*) FILTER (WHERE scalengi_can_read_process(l.org_id,l.process_id,\
             $3)))::int AS readable",
            occurrence_rows!()
        ),
        &params,
    )
    .await?;
    let hidden = hidden_links(a, &counts);
    let occurrences = if a.can("process.read") {
        db::rows(
            tx,
            concat!(
                readable_sources!("target_object_id"),
                "SELECT l.process_id AS \"processId\",scalengi_reader_name(p.org_id,p.id,$3,p.name) AS \"processName\",\
                 p.catalog_id AS \"catalogId\",l.element_id AS \"elementId\",\
                 left(coalesce(nullif(e.label,''),e.semantic_type,e.type),120) \
                 AS \"elementLabel\",e.type AS \"shapeId\"",
                occurrence_rows!(),
                " AND l.process_id IN (SELECT process_id FROM readable) \
                 ORDER BY lower(scalengi_translated(p.translations,'name',p.name)),p.id,lower(e.label),l.element_id LIMIT 500"
            ),
            &params,
        )
        .await?
    } else {
        Vec::new()
    };
    let (occurrences, veiled) = veil_sources(tx, a, occurrences, "inventory", object).await?;
    Ok(json!({"occurrences":occurrences,"hidden":hidden + veiled}))
}

/// Parents of a diagram: elements of other diagrams whose links point at it,
/// in the diagrams the actor can read; the others are only counted. A link may aim at
/// one element of this diagram (`targetElementId`). Rights are applied before LIMIT.
pub(crate) async fn link_sources(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    catalog::process_access(tx, a, process, false).await?;
    let params = [id(a.org), id(process), id(a.user)];
    let counts = db::one(
        tx,
        concat!(
            "SELECT count(*)::int AS total,\
             (count(*) FILTER (WHERE scalengi_can_read_process(l.org_id,l.process_id,\
             $3)))::int AS readable",
            source_rows!()
        ),
        &params,
    )
    .await?;
    let hidden = hidden_links(a, &counts);
    let sources = without_nulls(
        db::rows(
            tx,
            concat!(
                readable_sources!("target_process_id"),
                "SELECT l.process_id AS \"processId\",scalengi_reader_name(p.org_id,p.id,$3,p.name) AS \"processName\",\
                 p.catalog_id AS \"catalogId\",l.element_id AS \"elementId\",\
                 left(coalesce(nullif(e.label,''),e.semantic_type,e.type),120) \
                 AS \"elementLabel\",l.target_element_id AS \"targetElementId\"",
                source_rows!(),
                " AND l.process_id IN (SELECT process_id FROM readable) \
                 ORDER BY lower(scalengi_translated(p.translations,'name',p.name)),p.id,lower(e.label),l.element_id LIMIT 200"
            ),
            &params,
        )
        .await?,
    );
    let (sources, veiled) = veil_sources(tx, a, sources, "process", process).await?;
    Ok(json!({"sources":sources,"hidden":hidden + veiled}))
}

#[cfg(test)]
mod tests {
    use super::{ElementLink, valid_external_fields, web_address};
    use serde_json::{Value, json};

    #[test]
    fn external_links_open_web_addresses_only() {
        for good in [
            "https://example.org/a?b=c#d",
            "http://intranet/page",
            "HTTPS://example.org",
        ] {
            assert!(web_address(good), "{good}");
        }
        for bad in [
            "javascript:alert(1)",
            "data:text/html,x",
            "file:///etc/passwd",
            "//example.org",
            "example.org",
            "https://",
            "https://user:secret@example.org",
            "https://example.org/a b",
            "java\nscript:alert(1)",
            " https://example.org",
        ] {
            assert!(!web_address(bad), "{bad}");
        }
        assert!(!web_address(&format!("https://e.org/{}", "a".repeat(2000))));
    }

    #[test]
    fn label_and_address_belong_to_external_links() -> Result<(), serde_json::Error> {
        let link = |extra: Value| {
            let mut link = json!({"targetType":"external","targetId":uuid::Uuid::nil()});
            for (key, value) in extra.as_object().into_iter().flatten() {
                link[key] = value.clone();
            }
            serde_json::from_value::<ElementLink>(link)
        };
        assert!(valid_external_fields(&link(
            json!({"label":"Form","url":"https://example.org"})
        )?));
        assert!(!valid_external_fields(&link(
            json!({"label":" ","url":"https://example.org"})
        )?));
        assert!(!valid_external_fields(&link(json!({"label":"Form"}))?));
        assert!(!valid_external_fields(&link(
            json!({"label":"Form","url":"https://example.org","targetElementId":"a"})
        )?));
        assert!(!valid_external_fields(&link(
            json!({"targetType":"process","url":"https://example.org"})
        )?));
        assert!(valid_external_fields(&link(
            json!({"targetType":"process"})
        )?));
        Ok(())
    }
}
