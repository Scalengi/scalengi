//! Adapter of the members whose sign-in account lives in the identity service.
use crate::{
    application::{
        member_accounts::{self, Caller},
        request::{Command, Operation},
    },
    composition::State,
    context::{Origin, Session},
    error::{Error, Result},
};
use axum::http::HeaderMap;
use serde_json::Value;
use uuid::Uuid;

pub(super) fn handles(operation: Operation) -> bool {
    member_accounts::handles(operation)
}

pub(super) async fn execute(
    state: &State,
    origin: Origin,
    session: &Session,
    organization: Option<Uuid>,
    command: Command,
    headers: &HeaderMap,
) -> Result<Value> {
    // Account administration is rare: a tight envelope per administrator.
    if matches!(
        command.operation,
        Operation::SetMemberAuthentication
            | Operation::SetInstanceAdmin
            | Operation::SaveSsoProvisioning
    ) || (command.operation == Operation::AddMember && command.input.get("account").is_some())
    {
        state
            .limit(format!("identity-accounts:{}", session.user.id), 30)
            .await?;
    }
    let caller = Caller {
        origin,
        session,
        organization,
        raw_cookie: super::workspace::raw_cookie(headers),
        csrf: headers
            .get("x-csrf-token")
            .and_then(|v| v.to_str().ok())
            .unwrap_or(""),
        site: state.origin.as_deref().ok_or_else(Error::internal)?,
    };
    member_accounts::execute(
        state.service()?,
        &state.protocol,
        state.identity.as_ref().ok_or_else(Error::internal)?,
        caller,
        command,
    )
    .await
}
