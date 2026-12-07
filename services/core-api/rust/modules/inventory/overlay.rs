//! Inventory pages with the values extensions lay over numeric fields.
//! The projection stays here: an extension only supplies values and a summary.
use super::public::page_with_values;
use crate::{
    error::Result, extension::Overlay, infrastructure::database::Tx,
    modules::authorization::public::Actor, protocol::Protocol,
};
use serde_json::{Value, json};
use uuid::Uuid;

async fn first(p: &Protocol, tx: &mut Tx, a: &Actor, inventory: Uuid) -> Result<Option<Overlay>> {
    for hooks in p.hooks() {
        // Pages cover the whole inventory: no selection since reports were removed.
        if let Some(overlay) = hooks.inventory_overlay(tx, a, inventory, None).await? {
            return Ok(Some(overlay));
        }
    }
    Ok(None)
}

fn annotate(mut result: Value, overlay: Option<Overlay>) -> Value {
    if let Some(overlay) = overlay {
        // One portable field, whichever extension supplies the values.
        result["liveValues"] = overlay.summary;
    }
    result
}

pub(crate) async fn page(
    p: &Protocol,
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    query: &Value,
) -> Result<Value> {
    let overlay = first(p, tx, a, inventory).await?;
    let none = json!({});
    let values = overlay.as_ref().map_or(&none, |overlay| &overlay.values);
    let result = page_with_values(tx, a, inventory, query, values).await?;
    Ok(annotate(result, overlay))
}
