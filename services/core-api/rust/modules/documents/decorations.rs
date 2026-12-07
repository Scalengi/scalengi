//! One authorized batch, separate from native geometry and transaction receipts.
use crate::{
    error::Result,
    infrastructure::database::{self as db, Tx, id},
    modules::{authorization::public::Actor, catalog::public as catalog},
};
use serde_json::{Value, json};
use uuid::Uuid;
pub(crate) async fn canvas_projection(tx: &mut Tx, actor: &Actor, process: Uuid) -> Result<Value> {
    catalog::process_access(tx, actor, process, false).await?;
    // A reader of the published version gets its frozen assignments and links.
    if let super::reading::Reading::Copy(copy) = super::reading::reading(tx, actor, process).await?
    {
        let matrix = super::reading::copy_matrix(&copy);
        let (links, _) =
            super::links::visible_links(tx, actor, &copy["links"], Some(process)).await?;
        return Ok(
            json!({"documentRevision":matrix["documentRevision"],"responsibilityRevision":matrix["revision"],"linkRevision":copy["linkRevision"],"assignments":matrix["assignments"],"links":links}),
        );
    }
    // Keep the native head coherent with the assignments/links for the whole batch.
    db::rows(
        tx,
        "SELECT revision FROM modeling_documents WHERE org_id=$1 AND id=$2 FOR SHARE",
        &[id(actor.org), id(process)],
    )
    .await?;
    let matrix = super::responsibilities::responsibility_matrix(tx, actor, process).await?;
    let all = super::links::link_snapshot(tx, actor, process).await?;
    let (links, _) = super::links::visible_links(tx, actor, &all, Some(process)).await?;
    Ok(
        json!({"documentRevision":matrix["documentRevision"], "responsibilityRevision":matrix["revision"], "linkRevision":super::links::link_revision(tx,actor,process).await?, "assignments":matrix["assignments"], "links":links}),
    )
}
