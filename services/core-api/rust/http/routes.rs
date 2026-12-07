//! Canonical routing metadata shared with OpenAPI generation.
use crate::{
    application::request::Operation,
    error::{Error, Result},
};
use serde::Deserialize;
#[derive(Deserialize)]
pub(super) struct Route {
    pub path: String,
    pub method: String,
    pub operation: Operation,
    pub kind: String,
}
pub(super) fn routes() -> Result<Vec<Route>> {
    let routes: Vec<Route> = serde_json::from_str(include_str!("../../protocol/routes.json"))?;
    let mut operations = std::collections::HashSet::new();
    let mut endpoints = std::collections::HashSet::new();
    for route in &routes {
        if !operations.insert(route.operation) || !endpoints.insert((&route.path, &route.method)) {
            return Err(Error::internal());
        }
    }
    Ok(routes)
}
