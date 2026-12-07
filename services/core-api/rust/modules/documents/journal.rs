//! What a diagram commit leaves in the audit trail.
//!
//! The canvas autosaves every gesture: moving an object sends up to fifteen commits a
//! second. Each used to write `document.committed`. Now the mutations of the commit say
//! what changed:
//!
//! - elements added or removed → `document.elements.updated`, at once, with the counts;
//! - the diagram title → `document.renamed`, at once, title before and after;
//! - anything else (layout, style, labels, properties, reconnections) → at most one
//!   `document.edited` per diagram, user and window of [`WINDOW_MINUTES`].
//!
//! Coalescing only skips an insert: no event is ever updated or deleted, the runtime role
//! keeps `SELECT` and `INSERT` on `audit_events` and nothing more.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Tx, id},
    modules::authorization::public::{self as auth, Actor},
};
use serde_json::{Value, json};
use uuid::Uuid;

/// Length of the window in which edits of one user on one diagram share one event.
pub(crate) const WINDOW_MINUTES: i64 = 15;

/// What one validated transaction changes, as far as the audit trail cares.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct CommitSummary {
    /// Nodes and edges added.
    pub added: usize,
    /// Nodes and edges removed.
    pub removed: usize,
    /// Title before and after, when the transaction renames the diagram.
    pub title: Option<(String, String)>,
    /// Field changes on existing elements (geometry, style, label, properties…).
    pub edits: usize,
}

impl CommitSummary {
    /// Reads the mutations of a transaction already validated by `modeling::transaction`.
    pub(crate) fn of(command: &Value) -> Result<Self> {
        let mut summary = Self::default();
        for m in command["mutations"].as_array().ok_or_else(Error::invalid)? {
            match m["type"].as_str() {
                Some("add") => summary.added += 1,
                Some("remove") => summary.removed += 1,
                Some("set") => summary.edits += 1,
                Some("title") => {
                    let before = m["before"].as_str().ok_or_else(Error::invalid)?;
                    let after = m["after"].as_str().ok_or_else(Error::invalid)?;
                    if before != after {
                        summary.title = Some((before.to_owned(), after.to_owned()));
                    }
                }
                _ => return Err(Error::invalid()),
            }
        }
        Ok(summary)
    }
    /// Events written at once, whatever was written before.
    pub(crate) fn immediate(&self, revision: u64) -> Vec<(&'static str, Value)> {
        let mut events = Vec::new();
        if self.added + self.removed > 0 {
            events.push((
                "document.elements.updated",
                json!({"revision":revision,"elementsAdded":self.added,"elementsRemoved":self.removed}),
            ));
        }
        if let Some((before, after)) = &self.title {
            events.push((
                "document.renamed",
                json!({"revision":revision,"before":before,"after":after}),
            ));
        }
        events
    }
    /// True when only the coalesced `document.edited` may describe the commit.
    pub(crate) fn coalesced(&self) -> bool {
        self.added + self.removed == 0 && self.title.is_none() && self.edits > 0
    }
}

/// Writes the audit events of a commit, in its transaction.
pub(crate) async fn record(
    tx: &mut Tx,
    a: &Actor,
    doc: Uuid,
    revision: u64,
    command: &Value,
) -> Result<()> {
    let summary = CommitSummary::of(command)?;
    for (action, details) in summary.immediate(revision) {
        auth::audit_detail(tx, a, action, doc, None, details).await?;
    }
    if summary.coalesced() && !recently_edited(tx, a, doc).await? {
        auth::audit_detail(
            tx,
            a,
            "document.edited",
            doc,
            None,
            json!({"revision":revision,"windowMinutes":WINDOW_MINUTES}),
        )
        .await?;
    }
    Ok(())
}

/// Whether this user already has a `document.edited` event on this diagram in the current
/// window. The `(org_id, created_at)` index of the audit events bounds the scan to the window.
async fn recently_edited(tx: &mut Tx, a: &Actor, doc: Uuid) -> Result<bool> {
    let row = db::one(
        tx,
        "SELECT EXISTS(SELECT 1 FROM audit_events \
         WHERE org_id=$1 AND created_at>now()-make_interval(mins=>$4::int) \
         AND resource_id=$2 AND actor_id=$3 AND action='document.edited') AS found",
        &[
            id(a.org),
            id(doc),
            id(a.user),
            db::Param::Int(WINDOW_MINUTES),
        ],
    )
    .await?;
    Ok(row["found"] == true)
}

#[cfg(test)]
mod tests {
    use super::CommitSummary;
    use crate::error::Result;
    use serde_json::{Value, json};

    fn tx(mutations: Value) -> Value {
        json!({"protocolVersion":1,"id":"00000000-0000-4000-8000-000000000001","documentId":"00000000-0000-4000-8000-000000000002","baseRevision":3,"mutations":mutations})
    }
    fn set(kind: &str, id: &str, path: &[&str]) -> Value {
        json!({"type":"set","kind":kind,"id":id,"path":path,"before":{"exists":true,"value":{"x":0,"y":0}},"after":{"exists":true,"value":{"x":10,"y":4}}})
    }

    #[test]
    fn a_move_only_commit_writes_no_immediate_event_and_is_coalesced() -> Result<()> {
        let s = CommitSummary::of(&tx(json!([
            set("node", "task-1", &["position"]),
            set("node", "task-1", &["size"]),
            set("edge", "flow-1", &["waypoints"]),
            set("node", "task-2", &["style", "fill"]),
        ])))?;
        assert_eq!(s.edits, 4);
        assert!(s.immediate(4).is_empty());
        assert!(s.coalesced());
        Ok(())
    }

    #[test]
    fn adding_an_element_writes_one_event_with_the_counts() -> Result<()> {
        let s = CommitSummary::of(&tx(json!([
            {"type":"add","kind":"node","element":{"id":"task-3","shapeId":"bpmn.task","label":"Vérifier","position":{"x":0,"y":0},"size":{"width":120,"height":80}}},
            set("node", "task-1", &["position"]),
        ])))?;
        let events = s.immediate(7);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, "document.elements.updated");
        assert_eq!(
            events[0].1,
            json!({"revision":7,"elementsAdded":1,"elementsRemoved":0})
        );
        assert!(!s.coalesced());
        Ok(())
    }

    #[test]
    fn removing_elements_and_renaming_write_their_own_events() -> Result<()> {
        let s = CommitSummary::of(&tx(json!([
            {"type":"remove","kind":"node","element":{"id":"task-1"}},
            {"type":"remove","kind":"edge","element":{"id":"flow-1"}},
            {"type":"title","before":"Achats","after":"Achats fournisseurs"},
        ])))?;
        let events = s.immediate(9);
        assert_eq!(
            events.iter().map(|e| e.0).collect::<Vec<_>>(),
            ["document.elements.updated", "document.renamed"]
        );
        assert_eq!(events[0].1["elementsRemoved"], 2);
        assert_eq!(events[1].1["before"], "Achats");
        assert_eq!(events[1].1["after"], "Achats fournisseurs");
        assert!(!s.coalesced());
        Ok(())
    }

    #[test]
    fn a_label_or_property_edit_is_coalesced_and_an_unchanged_title_is_ignored() -> Result<()> {
        let s = CommitSummary::of(&tx(json!([
            set("node", "task-1", &["label"]),
            set("node", "task-1", &["properties", "owner"]),
            {"type":"title","before":"Achats","after":"Achats"},
        ])))?;
        assert!(s.title.is_none());
        assert!(s.immediate(2).is_empty());
        assert!(s.coalesced());
        Ok(())
    }

    #[test]
    fn an_unknown_mutation_is_refused() {
        assert!(CommitSummary::of(&tx(json!([{"type":"rotate"}]))).is_err());
        assert!(CommitSummary::of(&json!({})).is_err());
    }
}
