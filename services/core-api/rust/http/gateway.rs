//! Gateway to extension services (ADR 0031). The browser and producers only reach the
//! Core: session, CSRF, budgets, membership, module switch and body limit are applied
//! here, exactly as for a Core route, before a signed forward.
use super::{machine, workspace};
use crate::{
    composition::State,
    context::Session,
    error::{Error, Result},
    extension::ExtensionRoute,
    extension_wire::{CallBody, MachineBody},
};
use axum::{
    Json,
    body::to_bytes,
    extract::{Request, State as ExtractState},
    http::header,
    response::{IntoResponse, Response},
};
use serde_json::json;
use uuid::Uuid;

pub(super) async fn handle(ExtractState(state): ExtractState<State>, request: Request) -> Response {
    let not_found = || Error::new(404, "NOT_FOUND").into_response();
    let Some(remote) = state.remote.clone() else {
        return not_found();
    };
    let Some(matched) = remote.route(request.method().as_str(), request.uri().path()) else {
        return not_found();
    };
    let route = matched.route();
    let request_id = request
        .extensions()
        .get::<String>()
        .cloned()
        .unwrap_or_default();
    if route.kind == "machine" {
        let result = match machine::admit(request, route).await {
            Ok((secret, input)) => {
                let body = MachineBody {
                    operation: route.operation.clone(),
                    secret,
                    input,
                };
                remote.call(&matched, &request_id, None, None, &body).await
            }
            Err(error) => Err(error),
        };
        return machine::respond(result, route);
    }
    let result = async {
        let (session, organization, body) = admit(&state, request, route).await?;
        let value = remote
            .call(
                &matched,
                &request_id,
                Some(session.user.id),
                Some(organization),
                &body,
            )
            .await?;
        let mut response = Json(value).into_response();
        workspace::cookies(&mut response, &session)?;
        Ok::<Response, Error>(response)
    }
    .await;
    result.unwrap_or_else(IntoResponse::into_response)
}

/// Same order as a Core workspace route: bearer refusal, session, CSRF, actor budget,
/// path and organization, bounded JSON body, then membership and module switch.
async fn admit(
    state: &State,
    request: Request,
    route: &ExtensionRoute,
) -> Result<(Session, Uuid, CallBody)> {
    let headers = request.headers().clone();
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(Error::new(401, "UNAUTHORIZED"));
    }
    // The service has its own transactions: it cannot see a preview's temporary member.
    super::view_as::outside(&headers)?;
    let method = request.method().as_str().to_owned();
    let path = request.uri().path().to_owned();
    let query = workspace::query(request.uri())?;
    let identity = state.identity.as_ref().ok_or_else(Error::internal)?;
    let session = identity.session(workspace::raw_cookie(&headers)).await?;
    // Nothing but the password change, then the required second factor.
    session.ready()?;
    if method != "GET" {
        super::csrf::mutation(
            &session,
            &headers,
            state.origin.as_deref().ok_or_else(Error::internal)?,
        )?;
    }
    let (key, maximum) = if route.writes {
        ("write", 120)
    } else {
        ("read", 360)
    };
    state
        .limit(format!("actor:{}:{key}", session.user.id), maximum)
        .await?;
    let target = workspace::target(&path, &route.path)?;
    let organization = headers
        .get("x-organization-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(Error::invalid)?;
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let bytes = to_bytes(request.into_body(), route.body_limit.unwrap_or(65536))
        .await
        .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
    if !bytes.is_empty()
        && content_type.split(';').next().map(str::trim) != Some("application/json")
    {
        return Err(Error::new(415, "INVALID_REQUEST"));
    }
    let input = if bytes.is_empty() {
        json!({})
    } else {
        crate::protocol::normalize(&serde_json::from_slice(&bytes)?)?
    };
    state
        .service()?
        .admit(&session, organization, &route.modules)
        .await?;
    Ok((
        session,
        organization,
        CallBody {
            operation: route.operation.clone(),
            id: target.id,
            child: target.child,
            element: target.element,
            input,
            query,
        },
    ))
}
