//! Members whose sign-in account lives in the identity service. The identity
//! service is called with the caller's own session, so only an instance administrator
//! creates accounts or changes how they sign in; the organization rights, the
//! membership and the audit trail stay with the workspace use cases.
use crate::modules::organization::public as org;
use crate::{
    application::{
        request::{Command, Operation, Target},
        workspace::Workspace,
    },
    context::{Origin, Session},
    error::{Error, Result},
    infrastructure::identity::{Account, AccountLookup, Identity, Relay},
    protocol::Protocol,
};
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) fn handles(operation: Operation) -> bool {
    matches!(
        operation,
        Operation::AddMember
            | Operation::MemberAuthentications
            | Operation::SetMemberAuthentication
            | Operation::InstanceAdmins
            | Operation::SetInstanceAdmin
            | Operation::SsoProvisioning
            | Operation::SaveSsoProvisioning
    )
}

/// The request as the HTTP layer admitted it: session, CSRF and budget already checked.
pub(crate) struct Caller<'a> {
    pub origin: Origin,
    pub session: &'a Session,
    pub organization: Option<Uuid>,
    pub raw_cookie: &'a str,
    pub csrf: &'a str,
    pub site: &'a str,
}

struct Call<'a> {
    service: &'a Workspace,
    protocol: &'a Protocol,
    identity: &'a Identity,
    caller: Caller<'a>,
}

pub(crate) async fn execute(
    service: &Workspace,
    protocol: &Protocol,
    identity: &Identity,
    caller: Caller<'_>,
    command: Command,
) -> Result<Value> {
    let call = Call {
        service,
        protocol,
        identity,
        caller,
    };
    match command.operation {
        Operation::AddMember => add(call, command).await,
        Operation::MemberAuthentications => list(call, command).await,
        Operation::SetMemberAuthentication => change(call, command).await,
        Operation::InstanceAdmins => instance_admins(call, command).await,
        Operation::SetInstanceAdmin => set_instance_admin(call, command).await,
        Operation::SsoProvisioning | Operation::SaveSsoProvisioning => {
            sso_provisioning(call, command).await
        }
        _ => Err(Error::internal()),
    }
}

impl Call<'_> {
    async fn run(&self, command: Command) -> Result<Value> {
        self.service
            .execute_from(
                self.caller.origin.clone(),
                self.caller.session,
                self.caller.organization,
                command,
            )
            .await
    }
    /// The accounts of `lookup`, for an instance administrator only.
    async fn admit(&self, lookup: &AccountLookup) -> Result<Vec<Account>> {
        self.identity
            .accounts(self.caller.raw_cookie, lookup)
            .await?
            .ok_or_else(|| Error::new(403, "IDENTITY_ADMIN_REQUIRED"))
    }
    /// The accounts the use case may need, after its own rights checks: the identity
    /// service is then asked for those only.
    async fn candidates(&self, command: &Command) -> Result<Vec<Uuid>> {
        self.service
            .account_candidates(
                self.caller.session,
                self.caller.organization,
                command.operation,
            )
            .await
    }
}

async fn list(call: Call<'_>, mut command: Command) -> Result<Value> {
    // A refusal is left to the use case below, which answers and records it.
    // Whoever an administrator views as never administers the installation (ADR 0054).
    let ids = if crate::context::viewing_as().is_none()
        && call.identity.instance_admin(call.caller.raw_cookie).await?
    {
        call.candidates(&command).await.ok()
    } else {
        None
    };
    let accounts = match ids {
        Some(ids) => {
            call.identity
                .accounts(call.caller.raw_cookie, &AccountLookup::Ids(ids))
                .await?
        }
        None => None,
    };
    command.target.identity = accounts.map(|accounts| {
        json!({"accounts": accounts
            .iter()
            .map(|a| json!({"id": a.id, "authProvider": a.auth_provider}))
            .collect::<Vec<_>>()})
    });
    call.run(command).await
}

/// First as usual; only an unknown address with `account` goes to the identity service,
/// once the organization rights and the chosen roles have been accepted.
async fn add(call: Call<'_>, mut command: Command) -> Result<Value> {
    let input: org::MemberInput = call.protocol.typed("memberInput", command.input.clone())?;
    // Only an instance administrator attaches an account of another organization.
    let instance_admin = call.identity.instance_admin(call.caller.raw_cookie).await?;
    let first = Command {
        operation: command.operation,
        target: Target {
            identity: Some(json!({ "instanceAdmin": instance_admin })),
            ..Target::default()
        },
        input: command.input.clone(),
        query: command.query.clone(),
    };
    match call.run(first).await {
        Err(error) if error.code == "ACCOUNT_NOT_REGISTERED" && input.account.is_some() => {}
        other => return other,
    }
    let new_account = input.account.as_ref().ok_or_else(Error::internal)?;
    let email = input.email.trim().to_lowercase();
    let accounts = call.admit(&AccountLookup::Email(email.clone())).await?;
    // An account that exists but never opened Scalengi is added as it is.
    let (account, created, password) = if let Some(existing) = accounts
        .iter()
        .find(|a| a.email.eq_ignore_ascii_case(&email))
    {
        (existing.clone(), false, None)
    } else {
        let provider = new_account.auth_provider.as_str();
        let chosen = new_account.password.clone();
        let password = match (new_account.auth_provider, chosen) {
            (org::AuthProvider::Oidc, _) => None,
            (_, Some(chosen)) => Some(Secret::Chosen(chosen)),
            _ => Some(Secret::Generated(temporary_password(&email)?)),
        };
        let body = json!({
            "email": email,
            "displayName": new_account.display_name,
            "role": "member",
            "authProvider": provider,
            "password": password.as_ref().map(Secret::value),
        });
        let relay = call
            .identity
            .create_account(
                call.caller.raw_cookie,
                call.caller.csrf,
                call.caller.site,
                &body,
            )
            .await?;
        if relay.status != 201 {
            return Err(rejection(&relay));
        }
        (
            Account::read(&relay.payload)?,
            true,
            password.and_then(Secret::shown),
        )
    };
    command.target.identity = Some(json!({
        "id": account.id,
        "email": account.email,
        "displayName": account.display_name,
        "authProvider": account.auth_provider,
        "created": created,
        "instanceAdmin": true,
    }));
    let mut value = match call.run(command).await {
        Ok(value) => value,
        Err(error) => {
            // The membership was refused after the account was created: remove that
            // account again, so that a retry creates it afresh and shows its password.
            // The identity service deletes only a deactivated account.
            if created {
                let (cookie, csrf, site) =
                    (call.caller.raw_cookie, call.caller.csrf, call.caller.site);
                let off = json!({"isActive": false});
                if let Ok(relay) = call
                    .identity
                    .update_account(cookie, csrf, site, account.id, &off)
                    .await
                    && relay.status == 200
                {
                    let _ = call
                        .identity
                        .delete_account(cookie, csrf, site, account.id)
                        .await;
                }
            }
            return Err(error);
        }
    };
    value["accountCreated"] = json!(created);
    value["temporaryPassword"] = json!(password);
    Ok(value)
}

/// Never one's own mode, checked here and again by the application and the identity
/// service. The identity service revokes the member's sessions when the mode changes.
async fn change(call: Call<'_>, command: Command) -> Result<Value> {
    let user = command.target.id()?;
    if user == call.caller.session.user.id {
        return Err(Error::new(403, "SELF_AUTHENTICATION"));
    }
    let input: org::MemberAuthentication = call
        .protocol
        .typed("memberAuthenticationInput", command.input)?;
    let next = input.auth_provider.as_str().to_owned();
    // The organization rights are checked before the identity
    // service is asked anything.
    call.run(Command {
        operation: Operation::SetMemberAuthentication,
        target: Target {
            id: Some(user),
            identity: Some(json!({"authProvider": next, "applied": false})),
            ..Target::default()
        },
        input: json!({}),
        query: json!({}),
    })
    .await?;
    let accounts = call.admit(&AccountLookup::Ids(vec![user])).await?;
    let current = accounts
        .into_iter()
        .find(|a| a.id == user)
        .ok_or_else(|| Error::new(404, "NOT_FOUND"))?;
    let step = |applied: bool| Command {
        operation: Operation::SetMemberAuthentication,
        target: Target {
            id: Some(user),
            identity: Some(json!({
                "authProvider": next,
                "previous": current.auth_provider,
                "applied": applied,
            })),
            ..Target::default()
        },
        input: json!({}),
        query: json!({}),
    };
    let checked = call.run(step(false)).await?;
    let chosen = input
        .password
        .filter(|_| input.auth_provider != org::AuthProvider::Oidc)
        .map(Secret::Chosen);
    if current.auth_provider == next && chosen.is_none() {
        return Ok(checked);
    }
    // A single sign-on account has no password: without a chosen one it receives a
    // temporary one. A chosen password also resets the password of a password account.
    let password = match chosen {
        Some(chosen) => Some(chosen),
        None if current.auth_provider == "oidc" && next != "oidc" => {
            Some(Secret::Generated(temporary_password(&current.email)?))
        }
        None => None,
    };
    let mut body = json!({"authProvider": next});
    if let Some(password) = &password {
        body["password"] = json!(password.value());
    }
    let relay = call
        .identity
        .update_account(
            call.caller.raw_cookie,
            call.caller.csrf,
            call.caller.site,
            user,
            &body,
        )
        .await?;
    if relay.status != 200 {
        return Err(rejection(&relay));
    }
    let mut value = call.run(step(true)).await?;
    value["temporaryPassword"] = json!(password.and_then(Secret::shown));
    Ok(value)
}

/// Who administers the instance. The accounts come from the identity
/// service for an instance administrator only.
async fn instance_admins(call: Call<'_>, mut command: Command) -> Result<Value> {
    let ids = if call.identity.instance_admin(call.caller.raw_cookie).await? {
        call.candidates(&command).await.ok()
    } else {
        None
    };
    let accounts = if let Some(ids) = ids {
        let mut accounts = call.admit(&AccountLookup::Admins).await?;
        let known: std::collections::HashSet<Uuid> = accounts.iter().map(|a| a.id).collect();
        let ids = ids.into_iter().filter(|id| !known.contains(id)).collect();
        accounts.extend(call.admit(&AccountLookup::Ids(ids)).await?);
        Some(accounts)
    } else {
        None
    };
    command.target.identity = accounts.map(|accounts| {
        json!({"accounts": accounts
            .iter()
            .map(|a| json!({
                "id": a.id, "email": a.email, "displayName": a.display_name,
                "role": a.role, "isActive": a.is_active,
            }))
            .collect::<Vec<_>>()})
    });
    call.run(command).await
}

/// Promotes or demotes an administrator of the instance: checked by the workspace
/// (member of this organization, never oneself), applied by the identity service (never
/// the last active administrator), then audited.
async fn set_instance_admin(call: Call<'_>, command: Command) -> Result<Value> {
    let user = command.target.id()?;
    let input: org::InstanceAdmin = call
        .protocol
        .typed("instanceAdminInput", command.input.clone())?;
    let admin = input.admin;
    let step = |applied: bool| Command {
        operation: Operation::SetInstanceAdmin,
        target: Target {
            id: Some(user),
            identity: Some(json!({"admin": admin, "applied": applied})),
            ..Target::default()
        },
        input: json!({}),
        query: json!({}),
    };
    if !call.identity.instance_admin(call.caller.raw_cookie).await? {
        return Err(Error::new(403, "IDENTITY_ADMIN_REQUIRED"));
    }
    call.run(step(false)).await?;
    let relay = call
        .identity
        .update_account(
            call.caller.raw_cookie,
            call.caller.csrf,
            call.caller.site,
            user,
            &json!({"role": if admin { "admin" } else { "member" }}),
        )
        .await?;
    if relay.status != 200 {
        return Err(rejection(&relay));
    }
    call.run(step(true)).await
}

/// Where the first single sign-on of an account lands. Reading is open to the
/// managers of the members; saving needs an instance administrator.
async fn sso_provisioning(call: Call<'_>, mut command: Command) -> Result<Value> {
    let instance_admin = call.identity.instance_admin(call.caller.raw_cookie).await?;
    command.target.identity = Some(json!({
        "instanceAdmin": instance_admin,
        "designated": call.service.designated_organization(),
    }));
    call.run(command).await
}

/// A password sent to the identity service: only a generated one is shown back, once.
enum Secret {
    Chosen(String),
    Generated(String),
}
impl Secret {
    fn value(&self) -> &str {
        match self {
            Self::Chosen(value) | Self::Generated(value) => value,
        }
    }
    fn shown(self) -> Option<String> {
        match self {
            Self::Chosen(_) => None,
            Self::Generated(value) => Some(value),
        }
    }
}

/// The identity message stays there; only a stable code reaches the browser.
fn rejection(relay: &Relay) -> Error {
    let code = relay.payload["error"]["code"].as_str().unwrap_or("");
    match (relay.status, code) {
        (400, "oidc_disabled") => Error::new(400, "SSO_NOT_CONFIGURED"),
        (400, "weak_password") => Error::new(400, "WEAK_PASSWORD"),
        (400, "password_contains_email") => Error::new(400, "PASSWORD_CONTAINS_EMAIL"),
        (409, "email_exists") => Error::new(409, "ALREADY_EXISTS"),
        (409, "last_admin") => Error::new(409, "LAST_INSTANCE_ADMIN"),
        (400, _) => Error::new(400, "IDENTITY_REQUEST_REJECTED"),
        (401, _) => Error::new(401, "UNAUTHORIZED"),
        (403, _) => Error::new(403, "IDENTITY_ADMIN_REQUIRED"),
        (404, _) => Error::new(404, "NOT_FOUND"),
        (409, _) => Error::new(409, "IDENTITY_REQUEST_REJECTED"),
        (429, _) => Error::new(429, "RATE_LIMITED"),
        _ => Error::new(503, "IDENTITY_UNAVAILABLE"),
    }
}

/// 16 characters in four groups, from an alphabet without look-alikes, with at least
/// one capital, small letter and digit; the dashes are the symbols the policy asks for.
pub(crate) fn temporary_password(email: &str) -> Result<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let local = email.split('@').next().unwrap_or("").to_lowercase();
    loop {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| Error::internal())?;
        // 256 = 4 × 57 + 28: drop the biased tail rather than skew the alphabet.
        let letters: Vec<char> = bytes
            .iter()
            .filter(|b| usize::from(**b) < ALPHABET.len() * 4)
            .map(|b| char::from(ALPHABET[usize::from(*b) % ALPHABET.len()]))
            .collect();
        if letters.len() < 16 {
            continue;
        }
        let password = letters
            .chunks(4)
            .take(4)
            .map(|c| c.iter().collect::<String>())
            .collect::<Vec<_>>()
            .join("-");
        let fits = password.chars().any(|c| c.is_ascii_uppercase())
            && password.chars().any(|c| c.is_ascii_lowercase())
            && password.chars().any(|c| c.is_ascii_digit())
            && (local.len() < 4 || !password.to_lowercase().contains(&local));
        if fits {
            return Ok(password);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::temporary_password;
    #[test]
    fn temporary_passwords_meet_the_identity_policy_and_differ() -> crate::error::Result<()> {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..200 {
            let password = temporary_password("alice@example.com")?;
            assert_eq!(password.chars().count(), 19);
            assert!(password.chars().any(|c| c.is_ascii_uppercase()));
            assert!(password.chars().any(|c| c.is_ascii_lowercase()));
            assert!(password.chars().any(|c| c.is_ascii_digit()));
            assert!(password.contains('-'));
            assert!(!password.chars().any(|c| "0O1lI".contains(c)));
            assert!(seen.insert(password));
        }
        Ok(())
    }
}
