//! What each person reads of a diagram. Without an approval workflow there is one
//! document: everyone reads the work in progress of a published (or À revoir) entry.
//! With a workflow, writers (Gérer, Modifier, Créer on their own entry) read the
//! draft, unless the page shows the published version (reading mode); a person who
//! only reads (Voir) reads the published version, frozen; a designated validator
//! without a published version reads the version they have to decide.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Tx, id},
    modules::{authorization::public::Actor, catalog::public as catalog},
    protocol::Protocol,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

pub(crate) enum Reading {
    Current,
    /// The frozen copy: `process_versions` row with its snapshot, metadata,
    /// responsibilities and links.
    Copy(Value),
}
const COPY: &str = "SELECT v.id,v.number,v.status,v.snapshot,v.metadata,v.responsibilities,\
                    v.responsibility_revision AS \"responsibilityRevision\",v.links,\
                    v.link_revision AS \"linkRevision\",v.document_revision AS \"documentRevision\",\
                    v.process_version AS \"processVersion\",\
                    coalesce((SELECT max(e.created_at) FROM process_version_events e \
                    WHERE e.org_id=v.org_id AND e.process_id=v.process_id AND e.version_id=v.id \
                    AND e.to_status='published'),v.updated_at) AS \"publishedAt\" \
                    FROM process_versions v \
                    WHERE v.org_id=$1 AND v.process_id=$2 AND ";

/// The published version of an entry, if any.
pub(crate) async fn published(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Option<Value>> {
    Ok(db::rows(
        tx,
        db::Statement::new(COPY).push("v.status='published'"),
        &[id(a.org), id(process)],
    )
    .await?
    .into_iter()
    .next())
}
/// The translations frozen with a copy; one made before they existed has none.
pub(super) fn translations_of(metadata: &Value) -> &Value {
    static NONE: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| json!({}));
    metadata
        .get("translations")
        .filter(|texts| texts.is_object())
        .unwrap_or(&NONE)
}
/// Whether this request comes from a page that shows the published version.
fn published_reading() -> bool {
    db::ORIGIN
        .try_with(|origin| origin.published_reading)
        .unwrap_or(false)
}
pub(crate) async fn reading(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Reading> {
    // Without an approval workflow, reading and writing share one document.
    let enabled = super::reviews::enabled(tx, a, process).await?;
    if catalog::process_level(tx, a, process).await? != "view" {
        if enabled
            && published_reading()
            && let Some(copy) = published(tx, a, process).await?
        {
            return Ok(Reading::Copy(copy));
        }
        return Ok(Reading::Current);
    }
    let row = db::one(
        tx,
        "SELECT status FROM processes WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    if !enabled && (row["status"] == "active" || row["status"] == "review") {
        return Ok(Reading::Current);
    }
    if let Some(copy) = published(tx, a, process).await? {
        return Ok(Reading::Copy(copy));
    }
    if let Some(version) = super::reviews::pending_for(tx, a, process)
        .await?
        .into_iter()
        .next()
    {
        let copy = db::one(
            tx,
            db::Statement::new(COPY).push("v.id=$3"),
            &[id(a.org), id(process), id(version)],
        )
        .await?;
        return Ok(Reading::Copy(copy));
    }
    Err(Error::new(403, "FORBIDDEN"))
}
/// Whether the actor reads a frozen copy.
/// Light: the live frames ask it every few seconds, without loading the copy.
pub(crate) async fn reads_copy(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<bool> {
    let enabled = super::reviews::enabled(tx, a, process).await?;
    if catalog::process_level(tx, a, process).await? != "view" {
        return Ok(enabled && published_reading() && published(tx, a, process).await?.is_some());
    }
    let row = db::one(
        tx,
        "SELECT status FROM processes WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    let open = row["status"] == "active" || row["status"] == "review";
    Ok(enabled || !open)
}
/// Refuses the routes that read the work in progress to someone who reads a frozen copy.
pub(crate) async fn current_only(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<()> {
    match reading(tx, a, process).await? {
        Reading::Current => Ok(()),
        Reading::Copy(_) => Err(Error::new(403, "PUBLISHED_VERSION_ONLY")),
    }
}
/// What the context says: the reading mode, the published version and, for writers,
/// whether the work in progress changed since. A reader sees the published name and
/// description.
pub(crate) async fn describe(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    context: &mut Value,
    p: &Protocol,
) -> Result<()> {
    let summary = |v: &Value| json!({"id":v["id"],"number":v["number"],"status":v["status"],"publishedAt":v["publishedAt"]});
    match reading(tx, a, process).await? {
        Reading::Copy(copy) => {
            context["reading"] = json!("published");
            context["published"] = summary(&copy);
            // A writer reading the published version edits by opening the draft.
            context["changed"] = if context["level"] != "view" {
                context["editable"] = json!(false);
                json!(super::versions::changed_since(tx, a, process, &copy, p).await?)
            } else {
                json!(false)
            };
            for key in ["name", "description"] {
                if let Some(value) = copy["metadata"].get(key) {
                    context["process"][key] = value.clone();
                }
            }
            context["process"]["translations"] = translations_of(&copy["metadata"]).clone();
        }
        Reading::Current => {
            context["reading"] = json!("current");
            let copy = published(tx, a, process).await?;
            context["changed"] = match &copy {
                Some(copy) => json!(super::versions::changed_since(tx, a, process, copy, p).await?),
                None => json!(false),
            };
            context["published"] = copy.as_ref().map(summary).unwrap_or(Value::Null);
        }
    }
    Ok(())
}
/// The frozen snapshot in the shape of the document route.
pub(crate) fn copy_snapshot(copy: &Value) -> Value {
    let mut snapshot = copy["snapshot"].clone();
    snapshot["editable"] = json!(false);
    snapshot
}
/// The frozen assignments of an element, with those of its frozen ancestors.
pub(crate) fn copy_responsibilities(copy: &Value, element: &str) -> Result<Value> {
    let nodes = copy["snapshot"]["document"]["nodes"]
        .as_array()
        .ok_or_else(Error::internal)?;
    let all = copy["responsibilities"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let exists = nodes.iter().any(|n| n["id"] == element)
        || copy["snapshot"]["document"]["edges"]
            .as_array()
            .is_some_and(|e| e.iter().any(|n| n["id"] == element));
    if !exists {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    let direct: Vec<_> = all
        .iter()
        .filter(|r| r["elementId"] == element)
        .cloned()
        .collect();
    let mut inherited = Vec::new();
    let mut seen = vec![element.to_owned()];
    let mut parent = nodes
        .iter()
        .find(|n| n["id"] == element)
        .and_then(|n| n["parentId"].as_str());
    while let Some(id) = parent {
        if seen.iter().any(|s| s == id) {
            break;
        }
        seen.push(id.to_owned());
        let node = nodes.iter().find(|n| n["id"] == id);
        let label = node.map(|n| n["label"].clone()).unwrap_or(Value::Null);
        for row in all.iter().filter(|r| r["elementId"] == id) {
            let mut row = row.clone();
            row["inheritedFrom"] = label.clone();
            inherited.push(row);
        }
        parent = node.and_then(|n| n["parentId"].as_str());
    }
    let truncated = inherited.len() > 512;
    inherited.truncate(512);
    Ok(
        json!({"revision":copy["responsibilityRevision"],"editable":false,"direct":direct,"inherited":inherited,"truncated":truncated}),
    )
}
/// The frozen RACI matrix.
pub(crate) fn copy_matrix(copy: &Value) -> Value {
    json!({"documentRevision":copy["snapshot"]["revision"],"revision":copy["responsibilityRevision"],"assignments":copy["responsibilities"].as_array().cloned().unwrap_or_default()})
}

/// What the texts written around a diagram (feedback, links from
/// other diagrams) may show of it. A person who reads a frozen copy gets the name, the
/// element labels and the links of that copy, never those of the work in progress.
pub(crate) enum Shown {
    /// The work in progress: the caller's rows stand as they are.
    Current,
    Copy {
        name: Value,
        /// Label of each element of the copy, by identifier.
        labels: HashMap<String, Value>,
        links: Vec<Value>,
    },
    /// The entry is listed but its diagram is not readable yet.
    Nothing,
}
impl Shown {
    /// Label of an element of the copy; `None` when the copy does not hold it.
    pub(crate) fn label(&self, element: &str) -> Option<Value> {
        match self {
            Self::Copy { labels, .. } => labels.get(element).cloned(),
            _ => None,
        }
    }
}
pub(crate) async fn shown(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Shown> {
    let copy = match reading(tx, a, process).await {
        Ok(Reading::Current) => return Ok(Shown::Current),
        Ok(Reading::Copy(copy)) => copy,
        Err(error) if error.code == "FORBIDDEN" => return Ok(Shown::Nothing),
        Err(error) => return Err(error),
    };
    let mut labels = HashMap::new();
    for (list, fallback) in [("nodes", "shapeId"), ("edges", "kind")] {
        for element in copy["snapshot"]["document"][list]
            .as_array()
            .into_iter()
            .flatten()
        {
            let Some(key) = element["id"].as_str() else {
                continue;
            };
            let label = match element["label"].as_str() {
                Some(text) if !text.is_empty() => json!(text.chars().take(120).collect::<String>()),
                _ => element[fallback].clone(),
            };
            labels.insert(key.to_owned(), label);
        }
    }
    let mut record = json!({
        "name": copy["metadata"]["name"],
        "translations": translations_of(&copy["metadata"]),
    });
    crate::domain::translations::present(a.content.as_ref(), &mut record);
    Ok(Shown::Copy {
        name: record["name"].take(),
        labels,
        links: copy["links"].as_array().cloned().unwrap_or_default(),
    })
}
