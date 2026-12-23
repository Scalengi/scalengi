//! Second factor of accounts with a password (ADR 0063), relayed to the identity service,
//! which holds the secrets and checks the password, the code and the administrator role.
use crate::{
    application::request::Operation,
    composition::State,
    error::{Error, Result},
};
use axum::{
    Json,
    body::to_bytes,
    extract::Request,
    http::header,
    response::{IntoResponse, Response},
};
use serde_json::Value;

pub(super) fn handles(operation: Operation) -> bool {
    matches!(
        operation,
        Operation::AccountSecondFactor
            | Operation::StartSecondFactor
            | Operation::ConfirmSecondFactor
            | Operation::RenewRecoveryCodes
            | Operation::DisableSecondFactor
            | Operation::MemberSecondFactor
            | Operation::ResetSecondFactor
            | Operation::SecondFactorSetting
            | Operation::SaveSecondFactorSetting
    )
}

/// The stable code of a refusal of the identity service about a second factor.
pub(super) fn refusal(status: u16, payload: &Value) -> Option<&'static str> {
    if !matches!(status, 400 | 401 | 409) {
        return None;
    }
    match payload["error"]["code"].as_str()? {
        "second_factor_required" => Some("SECOND_FACTOR_REQUIRED"),
        "second_factor_invalid" => Some("SECOND_FACTOR_INVALID"),
        "second_factor_locked" => Some("SECOND_FACTOR_LOCKED"),
        "second_factor_unavailable" => Some("SECOND_FACTOR_UNAVAILABLE"),
        "second_factor_expired" => Some("SECOND_FACTOR_EXPIRED"),
        "second_factor_mandatory" => Some("SECOND_FACTOR_MANDATORY"),
        "second_factor_own_first" => Some("SECOND_FACTOR_OWN_FIRST"),
        "second_factor_off" => Some("SECOND_FACTOR_OFF"),
        "second_factor_not_applicable" => Some("SECOND_FACTOR_NOT_APPLICABLE"),
        _ => None,
    }
}

pub(super) async fn handle(
    state: &State,
    request: Request,
    operation: Operation,
) -> Result<Response> {
    let identity = state.identity.as_ref().ok_or_else(Error::internal)?;
    let origin = state.origin.as_deref().ok_or_else(Error::internal)?;
    if request.uri().query().is_some() {
        return Err(Error::invalid());
    }
    let raw_cookie = super::workspace::raw_cookie(request.headers()).to_owned();
    let session = identity.session(&raw_cookie).await?;
    let request_path = request.uri().path().to_owned();
    let own = |step: &str| format!("/api/auth/second-factor{step}");
    let setting = "/api/admin/settings/second-factor".to_owned();
    let account = |suffix: &str| {
        super::account_sessions::id_after(&request_path, "/api/admin/users/")
            .map(|id| format!("/api/admin/users/{id}/second-factor{suffix}"))
    };
    let (method, path, answer, input) = match operation {
        Operation::AccountSecondFactor => ("GET", own(""), "secondFactorStatus", None),
        Operation::StartSecondFactor => (
            "POST",
            own("/start"),
            "secondFactorEnrolment",
            Some("secondFactorConfirmationInput"),
        ),
        Operation::ConfirmSecondFactor => (
            "POST",
            own("/confirm"),
            "recoveryCodes",
            Some("secondFactorCodeInput"),
        ),
        Operation::RenewRecoveryCodes => (
            "POST",
            own("/recovery-codes"),
            "recoveryCodes",
            Some("secondFactorConfirmationInput"),
        ),
        Operation::DisableSecondFactor => (
            "POST",
            own("/disable"),
            "secondFactorStatus",
            Some("secondFactorConfirmationInput"),
        ),
        Operation::MemberSecondFactor => ("GET", account("")?, "secondFactorStatus", None),
        Operation::ResetSecondFactor => (
            "POST",
            account("/reset")?,
            "secondFactorStatus",
            Some("secondFactorResetInput"),
        ),
        Operation::SecondFactorSetting => ("GET", setting, "secondFactorSetting", None),
        Operation::SaveSecondFactorSetting => (
            "PATCH",
            setting,
            "secondFactorSetting",
            Some("secondFactorSettingInput"),
        ),
        _ => return Err(Error::internal()),
    };
    // Setting up a required second factor is what a session not ready yet is here for. A
    // password set by an administrator is changed first.
    let enrolling = matches!(
        operation,
        Operation::AccountSecondFactor
            | Operation::StartSecondFactor
            | Operation::ConfirmSecondFactor
    );
    if session.user.must_change_password || !enrolling {
        session.ready()?;
    }
    let relay = match input {
        None => {
            identity
                .second_factor(&path, method, &raw_cookie, "", "", None)
                .await?
        }
        Some(schema) => {
            super::csrf::mutation(&session, request.headers(), origin)?;
            state
                .limit(format!("second-factor:{}", session.user.id), 20)
                .await?;
            let headers = request.headers();
            let csrf = headers
                .get("x-csrf-token")
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_owned();
            if headers
                .get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next())
                .map(str::trim)
                != Some("application/json")
            {
                return Err(Error::new(415, "INVALID_REQUEST"));
            }
            let bytes = to_bytes(request.into_body(), 8 * 1024)
                .await
                .map_err(|_| Error::new(413, "INVALID_REQUEST"))?;
            let body = state
                .protocol
                .input(schema, serde_json::from_slice(&bytes)?)?;
            identity
                .second_factor(&path, method, &raw_cookie, &csrf, origin, Some(&body))
                .await?
        }
    };
    if let Some(code) = refusal(relay.status, &relay.payload) {
        return Err(Error::new(relay.status, code));
    }
    if relay.status == 400 && relay.payload["error"]["code"] == "invalid_current_password" {
        return Err(Error::new(400, "INVALID_CURRENT_PASSWORD"));
    }
    if relay.status != 200 {
        return Err(super::identity::upstream_error(relay.status));
    }
    state
        .protocol
        .validate(answer, &relay.payload)
        .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
    let mut response = Json(relay.payload).into_response();
    super::identity::cookies(&mut response, relay.cookies)?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn only_known_refusals_are_worded() {
        let refusal =
            |status, code: &str| super::refusal(status, &json!({"error": {"code": code}}));
        assert_eq!(
            refusal(401, "second_factor_required"),
            Some("SECOND_FACTOR_REQUIRED")
        );
        assert_eq!(refusal(401, "invalid_credentials"), None);
        assert_eq!(refusal(200, "second_factor_required"), None);
        assert_eq!(refusal(500, "second_factor_locked"), None);
    }
}
