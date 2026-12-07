//! Interfaces of extensions, served on the origin of the application (ADR 0031): the
//! content security policy stays `script-src 'self'`, and a browser never reaches a service.
use crate::{
    composition::State,
    error::{Error, Result},
    extension::WebBundle,
    extension_wire::asset,
};
use axum::{
    Json,
    extract::{Path, State as ExtractState},
    http::header,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

fn described(id: &str, title: &str, description: &str, web: Option<&WebBundle>) -> Value {
    let url = |file: &str| format!("/extensions/{id}/{file}");
    json!({
        "id": id,
        "title": title,
        "description": description,
        "entry": web.map(|web| url(&web.entry)),
        "style": web.and_then(|web| web.style.as_deref()).map(url),
    })
}

/// What the shell loads before its first render. Public like the application itself:
/// it names installed extensions, never an organization or its data.
pub(super) async fn list(ExtractState(state): ExtractState<State>) -> Json<Value> {
    let mut extensions = Vec::new();
    if state.workspace() {
        for (manifest, root) in state.protocol.installed_web() {
            let web = manifest.web.as_ref().filter(|_| root.is_some());
            extensions.push(described(
                &manifest.id,
                manifest.label.as_deref().unwrap_or(&manifest.title),
                &manifest.description,
                web,
            ));
        }
        if let Some(remote) = state.remote.as_ref() {
            for (id, title, description, web) in remote.described() {
                extensions.push(described(&id, &title, &description, web.as_ref()));
            }
        }
    }
    Json(json!({"extensions":extensions}))
}

pub(super) async fn file(
    ExtractState(state): ExtractState<State>,
    Path((id, path)): Path<(String, String)>,
) -> Result<Response> {
    let missing = || Error::new(404, "NOT_FOUND");
    let content_type = asset(&path).ok_or_else(missing)?;
    let installed = state
        .protocol
        .installed_web()
        .find(|(manifest, _)| manifest.id == id);
    let bytes = match installed {
        Some((manifest, root)) => {
            let root = root
                .filter(|_| manifest.web.is_some())
                .ok_or_else(missing)?;
            tokio::fs::read(root.join(&path))
                .await
                .map_err(|_| missing())?
        }
        None => {
            let remote = state.remote.as_ref().ok_or_else(missing)?;
            remote.asset(&id, &path).await?.as_ref().clone()
        }
    };
    Ok(([(header::CONTENT_TYPE, content_type)], bytes).into_response())
}
