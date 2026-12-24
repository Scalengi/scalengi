//! HTTP parsing, CSRF and response adaptation; no SQL or business transaction.
use crate::{
    application::{
        request::{Command, Operation, Target},
        workspace::after,
    },
    composition::State,
    context::{EditorContext, Origin, Session, VIEW_AS, viewing_as},
    error::{Error, Result},
};
use axum::{
    Json,
    extract::{Request, State as ExtractState},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;
fn parse_id(s: &str) -> Result<Uuid> {
    Uuid::parse_str(s).map_err(|_| Error::invalid())
}
pub fn query(uri: &axum::http::Uri) -> Result<Value> {
    let url =
        reqwest::Url::parse(&format!("http://localhost{uri}")).map_err(|_| Error::invalid())?;
    let mut obj = serde_json::Map::new();
    let mut seen = HashSet::new();
    for (k, v) in url.query_pairs() {
        // No NUL character reaches a statement.
        if !seen.insert(k.to_string()) || k.contains('\0') || v.contains('\0') {
            return Err(Error::invalid());
        }
        let value = if ["page", "limit", "after"].contains(&k.as_ref()) && k != "after" {
            json!(v.parse::<u64>().map_err(|_| Error::invalid())?)
        } else {
            json!(v)
        };
        obj.insert(k.to_string(), value);
    }
    Ok(Value::Object(obj))
}
/// The browser or client as it names itself, bounded: a header never widens a stored value.
pub(super) fn user_agent(headers: &axum::http::HeaderMap) -> String {
    headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .chars()
                .filter(|c| !c.is_control())
                .take(300)
                .collect()
        })
        .unwrap_or_default()
}
pub async fn handle(
    state: ExtractState<State>,
    req: Request,
    operation: Operation,
    pattern: &str,
) -> Result<Response> {
    match super::view_as::choice(req.headers())? {
        Some(choice) => {
            VIEW_AS
                .scope(choice, serve(state, req, operation, pattern))
                .await
        }
        None => serve(state, req, operation, pattern).await,
    }
}
async fn serve(
    ExtractState(s): ExtractState<State>,
    req: Request,
    operation: Operation,
    pattern: &str,
) -> Result<Response> {
    let headers = req.headers().clone();
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(Error::new(401, "UNAUTHORIZED"));
    }
    let method = req.method().as_str().to_owned();
    let path = req.uri().path().to_owned();
    let q = query(req.uri())?;
    // Kept on the audit events this request writes; a header never widens a database value.
    let origin = Origin {
        request_id: req
            .extensions()
            .get::<String>()
            .cloned()
            .unwrap_or_default(),
        client_address: req
            .extensions()
            .get::<super::peer::ClientAddress>()
            .map(|address| address.0.chars().take(64).collect())
            .unwrap_or_default(),
        user_agent: user_agent(&headers),
        method: method.clone(),
        route: pattern.chars().take(200).collect(),
        published_reading: headers
            .get("x-scalengi-reading")
            .is_some_and(|value| value.as_bytes() == b"published"),
        content_locale: headers
            .get("x-scalengi-content-language")
            .and_then(|value| value.to_str().ok())
            .map(|value| value.chars().take(20).collect()),
    };
    let identity = s.identity.as_ref().ok_or_else(Error::internal)?;
    let session = identity.session(raw_cookie(&headers)).await?;
    // Only the workspace is read before the account has done what it must: change a password
    // set by an administrator, then set up a required second factor.
    if operation != Operation::Workspace {
        session.ready()?;
    }
    let viewing = viewing_as().is_some();
    if viewing {
        operation.admit_viewing()?;
    }
    if method != "GET" {
        super::csrf::mutation(
            &session,
            &headers,
            s.origin.as_deref().ok_or_else(Error::internal)?,
        )?;
    }
    let live = path.contains("/document/live/");
    let budget = super::budgets::actor(operation);
    s.limit(
        format!("actor:{}:{}", session.user.id, budget.key),
        budget.maximum,
    )
    .await?;
    let target = target(&path, pattern)?;
    // Organizations are created by instance administrators only.
    if operation == Operation::CreateOrganization
        && !identity.instance_admin(raw_cookie(&headers)).await?
    {
        return Err(Error::new(403, "INSTANCE_ADMIN_REQUIRED"));
    }
    // A preview shows the rights of one organization, the open one.
    let organization = if !viewing
        && matches!(
            operation,
            Operation::Workspace | Operation::Preferences | Operation::CreateOrganization
        ) {
        None
    } else {
        Some(parse_id(
            headers
                .get("x-organization-id")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(Error::invalid)?,
        )?)
    };
    if operation == Operation::LiveFrame {
        return super::streaming::open(
            s,
            headers,
            session,
            EditorContext {
                organization: organization.ok_or_else(Error::invalid)?,
                document: target.id()?,
                editor: target.child()?,
            },
            after(&q)?,
        )
        .await;
    }
    let limit = if operation == Operation::SaveBranding {
        // Two base64 images (100 KB icon, 300 KB logo) and the name.
        560_000
    } else if operation == Operation::ImportHierarchy {
        // A whole map, with up to a few dozen BPMN diagrams read in the browser.
        25_000_000
    } else if path.ends_with("/import") {
        5_100_000
    } else if path.ends_with("/transactions") || operation == Operation::SaveInventoryObject {
        5_000_000
    } else if live {
        500_000
    } else {
        65536
    };
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    // A large body is read only for an admitted caller, a few at a time,
    // and the cost of its values is bounded before it is decoded.
    // The frequent small calls (presence, editor transactions) announce their length and
    // keep the cheap path; a body without a declared small length takes the large one.
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    let limit = match declared {
        Some(length) if length <= super::body::SMALL => limit.min(super::body::SMALL),
        _ => limit,
    };
    let large = limit > super::body::SMALL;
    // A declared length past the limit is refused before anything else.
    if large && declared.is_some_and(|length| length > limit) {
        return Err(Error::new(413, "INVALID_REQUEST"));
    }
    if large && let Some(organization) = organization {
        // The diagram or the catalogue the body is for: the right is checked on it too.
        let resource = matches!(
            operation,
            Operation::Commit
                | Operation::UpdatePresence
                | Operation::ImportDiagram
                | Operation::ImportProcess
                | Operation::ImportHierarchy
        )
        .then(|| target.id())
        .transpose()?;
        s.service()?
            .admit_body(&session, organization, operation, resource)
            .await?;
    }
    // The admitted body reserves its room before it is read, so the large
    // bodies in memory at once stay bounded however many requests are open.
    let _room = if large {
        Some(super::body::reserve(session.user.id, declared.unwrap_or(limit)).await?)
    } else {
        None
    };
    // A large body is received in full, within a bounded time, before it
    // takes one of the few decoding turns; a slow sender holds only its own connection.
    let bytes = super::body::receive(req.into_body(), limit, large).await?;
    let _turn = if bytes.len() > super::body::SMALL {
        Some(super::body::large_turn().await?)
    } else {
        None
    };
    if !bytes.is_empty()
        && content_type.split(';').next().map(str::trim) != Some("application/json")
    {
        return Err(Error::new(415, "INVALID_REQUEST"));
    }
    let input = if bytes.is_empty() {
        json!({})
    } else {
        if bytes.len() > super::body::SMALL {
            super::body::bounded(&bytes, super::body::MAX_COST)?;
        }
        super::body::decode(bytes)?
    };
    let command = Command {
        operation,
        target,
        input,
        query: q,
    };
    let value = if super::members::handles(operation) {
        super::members::execute(&s, origin, &session, organization, command, &headers).await?
    } else {
        s.service()?
            .execute_from(origin, &session, organization, command)
            .await?
    };
    let mut response = Json(value).into_response();
    cookies(&mut response, &session)?;
    Ok(response)
}
pub fn cookies(response: &mut Response, session: &Session) -> Result<()> {
    for c in &session.cookies {
        response.headers_mut().append(
            header::SET_COOKIE,
            HeaderValue::from_str(c).map_err(|_| Error::internal())?,
        );
    }
    Ok(())
}
pub(super) fn raw_cookie(headers: &axum::http::HeaderMap) -> &str {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
}
pub(super) fn target(path: &str, pattern: &str) -> Result<Target> {
    let mut target = Target::default();
    for (pattern, value) in pattern.split('/').zip(path.split('/')) {
        let value = percent_encoding::percent_decode_str(value)
            .decode_utf8()
            .map_err(|_| Error::invalid())?;
        match pattern {
            "{id}" => target.id = Some(parse_id(&value)?),
            "{child}" => target.child = Some(parse_id(&value)?),
            "{element}" if !value.contains('\0') => target.element = Some(value.into_owned()),
            "{element}" => return Err(Error::invalid()),
            _ => {}
        }
    }
    Ok(target)
}
