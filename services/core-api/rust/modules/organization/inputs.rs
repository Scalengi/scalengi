//! Typed inputs of the sensitive organization writes: members, access roles, instance
//! administrators and single sign-on provisioning. The protocol checks each input
//! against its contract schema first (`Protocol::typed`); these types then carry it
//! into the domain, so a renamed or missing field fails to compile instead of being
//! read as null. No `Debug`: some carry a password.
use serde::Deserialize;
use uuid::Uuid;

/// Governance level of a membership.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SecurityRole {
    Owner,
    Admin,
    Member,
}
impl SecurityRole {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }
}

/// How an account signs in.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AuthProvider {
    Local,
    Oidc,
    Both,
}
impl AuthProvider {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Oidc => "oidc",
            Self::Both => "both",
        }
    }
}

/// `memberInput`: adds a member by address. The schema allows only admin or member.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MemberInput {
    pub(crate) email: String,
    pub(crate) role: SecurityRole,
    pub(crate) access_role_id: Option<Uuid>,
    pub(crate) role_ids: Vec<Uuid>,
    pub(crate) account: Option<NewAccount>,
}

/// The sign-in account an instance administrator creates with the membership.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NewAccount {
    pub(crate) display_name: String,
    pub(crate) auth_provider: AuthProvider,
    pub(crate) password: Option<String>,
}

/// `memberUpdate`: governance level, access role and functions of a member.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MemberUpdate {
    pub(crate) role: SecurityRole,
    pub(crate) access_role_id: Option<Uuid>,
    pub(crate) role_ids: Vec<Uuid>,
}

/// `memberActive`: deactivates or reactivates a member.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MemberActive {
    pub(crate) active: bool,
}

/// `memberAuthenticationInput`: a member's sign-in mode, with an optional new password.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MemberAuthentication {
    pub(crate) auth_provider: AuthProvider,
    pub(crate) password: Option<String>,
}

/// `instanceAdminInput`: promotes or demotes an administrator of the instance.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InstanceAdmin {
    pub(crate) admin: bool,
}

/// `accessRoleInput`: name and permissions of an access role.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AccessRoleInput {
    pub(crate) name: String,
    pub(crate) permissions: Vec<String>,
}

/// `ssoProvisioningInput`: default access role of accounts created by single sign-on.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SsoProvisioningInput {
    pub(crate) access_role_id: Option<Uuid>,
}

#[cfg(test)]
mod tests {
    use super::{AuthProvider, MemberActive, MemberInput, MemberUpdate, SecurityRole};
    use serde_json::json;

    #[test]
    fn member_input_reads_the_contract_shape() -> Result<(), Box<dyn std::error::Error>> {
        let input: MemberInput = serde_json::from_value(json!({
            "email": "a@example.test",
            "role": "member",
            "accessRoleId": null,
            "roleIds": ["8f0c1f8e-8e0a-4b44-9a43-1f1f6b4b7c11"],
            "account": {"displayName": "Ada", "authProvider": "both"},
        }))?;
        assert!(input.role == SecurityRole::Member);
        assert_eq!(input.role_ids.len(), 1);
        let account = input.account.ok_or("account expected")?;
        assert!(account.auth_provider == AuthProvider::Both);
        assert!(account.password.is_none());
        Ok(())
    }

    #[test]
    fn unknown_fields_and_values_are_refused() {
        assert!(
            serde_json::from_value::<MemberActive>(json!({"active": true, "admin": true})).is_err()
        );
        assert!(
            serde_json::from_value::<MemberUpdate>(
                json!({"role": "root", "accessRoleId": null, "roleIds": []})
            )
            .is_err()
        );
    }
}
