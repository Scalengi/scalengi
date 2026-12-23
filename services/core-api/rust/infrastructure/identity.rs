use crate::context::{CLIENT, Session};
use crate::error::{Error, Result};
use crate::protocol::Protocol;
use futures_util::StreamExt;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::header;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
/// A sign-in account as the instance administration lists it.
#[derive(Clone, Debug)]
pub struct Account {
    pub id: uuid::Uuid,
    pub email: String,
    pub display_name: String,
    pub auth_provider: String,
    /// "admin" for an administrator of the instance.
    pub role: String,
    pub is_active: bool,
}
/// The accounts a members flow needs.
pub enum AccountLookup {
    /// These accounts, typically the members of one organization.
    Ids(Vec<uuid::Uuid>),
    /// The account of one address, if any.
    Email(String),
    /// The administrators of the instance.
    Admins,
}
/// Accounts per page of the identity service.
const PAGE: usize = 500;
impl Account {
    pub fn read(value: &Value) -> Result<Self> {
        let field = |key: &str| {
            value[key]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| Error::new(503, "IDENTITY_UNAVAILABLE"))
        };
        let auth_provider = field("authProvider")?;
        if !matches!(auth_provider.as_str(), "local" | "oidc" | "both") {
            return Err(Error::new(503, "IDENTITY_UNAVAILABLE"));
        }
        Ok(Self {
            id: uuid::Uuid::parse_str(&field("id")?)
                .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?,
            email: field("email")?,
            display_name: field("displayName")?,
            auth_provider,
            role: value["role"].as_str().unwrap_or("member").to_owned(),
            is_active: value["isActive"].as_bool().unwrap_or(true),
        })
    }
}
#[derive(Clone)]
pub struct Identity {
    url: reqwest::Url,
    client: reqwest::Client,
    secure: bool,
    protocol: Arc<Protocol>,
}
pub struct Relay {
    pub status: u16,
    pub payload: Value,
    pub cookies: Vec<String>,
    pub location: Option<String>,
}
pub fn cookie(raw: &str, secure: bool) -> String {
    raw.split(';')
        .map(str::trim)
        .filter(|c| {
            c.starts_with("__Host-scalengi_session=")
                || (!secure && c.starts_with("scalengi_session="))
        })
        .collect::<Vec<_>>()
        .join("; ")
}
/// Names the client of the request being served. The values are the Core's own reading of
/// the connection: nothing a browser sends under these names is ever relayed.
fn with_client(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    let Ok(client) = CLIENT.try_with(Clone::clone) else {
        return request;
    };
    [
        ("x-scalengi-request-id", client.request_id),
        ("x-scalengi-client-address", client.address),
        ("x-scalengi-user-agent", client.user_agent),
    ]
    .into_iter()
    .filter(|(_, value)| !value.is_empty())
    .fold(request, |request, (name, value)| {
        request.header(name, value)
    })
}
impl Identity {
    pub fn validate_url(url: &str) -> Result<reqwest::Url> {
        let url = reqwest::Url::parse(url).map_err(|_| Error::invalid())?;
        if !["http", "https"].contains(&url.scheme())
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err(Error::invalid());
        }
        Ok(url)
    }
    pub fn new(url: &str, secure: bool, protocol: Arc<Protocol>) -> Result<Self> {
        let url = Self::validate_url(url)?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| Error::internal())?;
        Ok(Self {
            url,
            client,
            secure,
            protocol,
        })
    }
    pub async fn call(
        &self,
        path: &str,
        method: &str,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        body: Option<&Value>,
    ) -> Result<Relay> {
        if !matches!(
            (method, path),
            ("GET", "/api/auth/me" | "/api/auth/bootstrap")
                | (
                    "GET",
                    "/api/auth/administration" | "/api/admin/settings/oidc"
                )
                | ("PATCH", "/api/admin/settings/oidc")
                | ("POST", "/api/auth/oidc/link")
                | (
                    "POST",
                    "/api/auth/login" | "/api/auth/logout" | "/api/auth/password"
                )
                | ("PATCH", "/api/auth/me")
        ) {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        self.send(path, method, raw_cookie, csrf, origin, body, 65536)
            .await
    }

    /// Whether the caller administers the instance's sign-in accounts.
    /// creating an organization and attaching an account that already belongs to
    /// another organization are theirs only.
    pub async fn instance_admin(&self, raw_cookie: &str) -> Result<bool> {
        let relay = self
            .call("/api/auth/administration", "GET", raw_cookie, "", "", None)
            .await?;
        match relay.status {
            200 => Ok(relay.payload["canManageIdentity"] == true),
            401 => Err(Error::new(401, "UNAUTHORIZED")),
            403 | 404 => Ok(false),
            _ => Err(Error::new(503, "IDENTITY_UNAVAILABLE")),
        }
    }
    /// Instance administration of sign-in accounts. Kept apart from `call`,
    /// whose approved paths never include account administration: only the members
    /// flow of the HTTP layer reaches these, after its own session and CSRF checks.
    /// `None` when the caller is not an instance administrator. The identity service
    /// answers pages of at most 500 accounts (backlog #14): a lookup names what it needs
    /// and never reads the whole installation.
    pub async fn accounts(
        &self,
        raw_cookie: &str,
        lookup: &AccountLookup,
    ) -> Result<Option<Vec<Account>>> {
        let queries: Vec<String> = match lookup {
            AccountLookup::Ids(ids) if ids.is_empty() => return Ok(Some(Vec::new())),
            AccountLookup::Ids(ids) => ids
                .chunks(PAGE)
                .map(|chunk| {
                    let ids: Vec<String> = chunk.iter().map(uuid::Uuid::to_string).collect();
                    format!("ids={}&limit={PAGE}", ids.join("%2C"))
                })
                .collect(),
            AccountLookup::Email(email) => vec![format!(
                "email={}&limit=1",
                utf8_percent_encode(email, NON_ALPHANUMERIC)
            )],
            AccountLookup::Admins => vec![format!("role=admin&limit={PAGE}")],
        };
        let mut accounts = Vec::new();
        for query in queries {
            let mut after: Option<String> = None;
            // The administrators of an instance fit in a few pages; a list of identifiers
            // in one, since a chunk is never longer than a page.
            for _ in 0..20 {
                let path = match &after {
                    Some(cursor) => format!("/api/admin/users?{query}&after={cursor}"),
                    None => format!("/api/admin/users?{query}"),
                };
                // About 300 bytes per account.
                let relay = self
                    .send(&path, "GET", raw_cookie, "", "", None, 1024 * 1024)
                    .await?;
                match relay.status {
                    200 => {}
                    401 => return Err(Error::new(401, "UNAUTHORIZED")),
                    403 => return Ok(None),
                    _ => return Err(Error::new(503, "IDENTITY_UNAVAILABLE")),
                }
                let users = relay.payload["users"]
                    .as_array()
                    .ok_or_else(|| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
                for user in users {
                    accounts.push(Account::read(user)?);
                }
                after = relay.payload["nextCursor"]
                    .as_str()
                    .and_then(|cursor| uuid::Uuid::parse_str(cursor).ok())
                    .map(|cursor| cursor.to_string());
                if after.is_none() || matches!(lookup, AccountLookup::Email(_)) {
                    break;
                }
            }
        }
        // The answer is checked against the question, whatever the service returned.
        accounts.retain(|account| match lookup {
            AccountLookup::Ids(ids) => ids.contains(&account.id),
            AccountLookup::Email(email) => account.email.eq_ignore_ascii_case(email),
            AccountLookup::Admins => account.role == "admin",
        });
        Ok(Some(accounts))
    }
    pub async fn create_account(
        &self,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        body: &Value,
    ) -> Result<Relay> {
        self.send(
            "/api/admin/users",
            "POST",
            raw_cookie,
            csrf,
            origin,
            Some(body),
            65536,
        )
        .await
    }
    pub async fn update_account(
        &self,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        account: uuid::Uuid,
        body: &Value,
    ) -> Result<Relay> {
        self.send(
            &format!("/api/admin/users/{account}"),
            "PATCH",
            raw_cookie,
            csrf,
            origin,
            Some(body),
            65536,
        )
        .await
    }
    /// Removes an account this flow has just created, when the membership that motivated
    /// it could not be recorded: no orphan account with an unseen password.
    pub async fn delete_account(
        &self,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        account: uuid::Uuid,
    ) -> Result<Relay> {
        self.send(
            &format!("/api/admin/users/{account}"),
            "DELETE",
            raw_cookie,
            csrf,
            origin,
            None,
            65536,
        )
        .await
    }

    /// The security journal of the instance. Apart from `call`, like the accounts: its
    /// answers are larger and the identity service alone decides who reads them.
    pub async fn security_journal(
        &self,
        path: &str,
        method: &str,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        body: Option<&Value>,
    ) -> Result<Relay> {
        let limit = match (method, path.split('?').next().unwrap_or("")) {
            // 100 events of at most a few kilobytes.
            ("GET", "/api/admin/security-events") => 1024 * 1024,
            ("POST", "/api/admin/security-events/export") => 32 * 1024 * 1024,
            ("GET" | "PATCH", "/api/admin/settings/security-retention") => 65536,
            _ => return Err(Error::new(404, "NOT_FOUND")),
        };
        self.send(path, method, raw_cookie, csrf, origin, body, limit)
            .await
    }

    /// The sessions of the caller's account, and closing them; an administrator closes
    /// every session of another account. The identity service checks the session, the
    /// security token and the administrator role.
    pub async fn account_sessions(
        &self,
        path: &str,
        method: &str,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        body: Option<&Value>,
    ) -> Result<Relay> {
        let segments: Vec<&str> = path.split('/').collect();
        let allowed = match (method, segments.as_slice()) {
            ("GET", ["", "api", "auth", "sessions"]) => true,
            ("POST", ["", "api", "auth", "sessions", "close-others"]) => true,
            ("DELETE", ["", "api", "auth", "sessions", handle]) => {
                uuid::Uuid::parse_str(handle).is_ok()
            }
            ("POST", ["", "api", "admin", "users", account, "sessions", "close"]) => {
                uuid::Uuid::parse_str(account).is_ok()
            }
            _ => false,
        };
        if !allowed {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        // 100 sessions of a few hundred bytes.
        self.send(path, method, raw_cookie, csrf, origin, body, 256 * 1024)
            .await
    }

    /// The second factor of the caller's account, of another account for an administrator,
    /// and who must have one. The identity service checks the session, the security token,
    /// the password, the code and the administrator role.
    pub async fn second_factor(
        &self,
        path: &str,
        method: &str,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        body: Option<&Value>,
    ) -> Result<Relay> {
        let segments: Vec<&str> = path.split('/').collect();
        let allowed = match (method, segments.as_slice()) {
            ("GET", ["", "api", "auth", "second-factor"]) => true,
            ("POST", ["", "api", "auth", "second-factor", step]) => {
                matches!(*step, "start" | "confirm" | "recovery-codes" | "disable")
            }
            ("GET", ["", "api", "admin", "users", account, "second-factor"])
            | (
                "POST",
                [
                    "",
                    "api",
                    "admin",
                    "users",
                    account,
                    "second-factor",
                    "reset",
                ],
            ) => uuid::Uuid::parse_str(account).is_ok(),
            ("GET" | "PATCH", ["", "api", "admin", "settings", "second-factor"]) => true,
            _ => false,
        };
        if !allowed {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        self.send(path, method, raw_cookie, csrf, origin, body, 65536)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn send(
        &self,
        path: &str,
        method: &str,
        raw_cookie: &str,
        csrf: &str,
        origin: &str,
        body: Option<&Value>,
        limit: usize,
    ) -> Result<Relay> {
        let unavailable = || Error::new(503, "IDENTITY_UNAVAILABLE");
        let url = self.url.join(path).map_err(|_| unavailable())?;
        let mut request = self
            .client
            .request(method.parse().map_err(|_| unavailable())?, url)
            .header(header::COOKIE, cookie(raw_cookie, self.secure))
            .header("x-csrf-token", csrf);
        request = with_client(request);
        if !origin.is_empty() {
            request = request.header(header::ORIGIN, origin);
        }
        if let Some(v) = body {
            request = request.json(v);
        }
        if method == "PATCH" && path == "/api/admin/settings/oidc" {
            request = request.timeout(Duration::from_secs(40));
        }
        let response = request.send().await.map_err(|_| unavailable())?;
        self.read_response(response, path, method, limit).await
    }

    /// Only these two GET destinations may carry a query and return a redirect.
    pub async fn oidc_redirect(&self, path: &str, raw_cookie: &str, query: &str) -> Result<Relay> {
        if !matches!(path, "/api/auth/oidc/start" | "/api/auth/oidc/callback") {
            return Err(Error::new(404, "NOT_FOUND"));
        }
        if query.len() > 8192 {
            return Err(Error::invalid());
        }
        let mut url = self.url.join(path).map_err(|_| Error::internal())?;
        url.set_query((!query.is_empty()).then_some(query));
        let request = self
            .client
            .get(url)
            .timeout(Duration::from_secs(40))
            .header(header::COOKIE, cookie(raw_cookie, self.secure));
        let response = with_client(request)
            .send()
            .await
            .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
        self.read_response(response, path, "GET", 65536).await
    }

    async fn read_response(
        &self,
        response: reqwest::Response,
        path: &str,
        method: &str,
        limit: usize,
    ) -> Result<Relay> {
        let unavailable = || Error::new(503, "IDENTITY_UNAVAILABLE");
        let status = response.status().as_u16();
        let location = if matches!(path, "/api/auth/oidc/start" | "/api/auth/oidc/callback")
            && matches!(status, 302 | 303 | 307)
        {
            Some(
                response
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .filter(|v| v.len() <= 8192)
                    .ok_or_else(unavailable)?
                    .to_owned(),
            )
        } else {
            None
        };
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err(unavailable());
        }
        let mut cookies = Vec::new();
        for h in response.headers().get_all(header::SET_COOKIE) {
            let v = h.to_str().map_err(|_| unavailable())?;
            if !v.starts_with("scalengi_session=") && !v.starts_with("__Host-scalengi_session=") {
                continue;
            }
            let attrs: Vec<_> = v
                .split(';')
                .skip(1)
                .map(|s| s.trim().to_ascii_lowercase())
                .collect();
            // The maintained provider emits a bare removal cookie after logout. It
            // contains no credential. Normalize only that confirmed 204 response,
            // with the exact host/path and namespace; active cookies stay strict.
            let removal = method == "POST"
                && path == "/api/auth/logout"
                && status == 204
                && v.split(';').next().is_some_and(|pair| {
                    ["scalengi_session=", "__Host-scalengi_session="].contains(&pair)
                })
                && attrs.iter().any(|s| s == "max-age=0");
            if removal {
                if !attrs.iter().any(|s| s == "path=/")
                    || attrs.iter().any(|s| s.starts_with("domain="))
                    || self.secure && !v.starts_with("__Host-scalengi_session=")
                {
                    return Err(Error::new(503, "UNSAFE_IDENTITY_COOKIE"));
                }
                cookies.push(format!(
                    "{}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{}",
                    if v.starts_with("__Host-scalengi_session=") {
                        "__Host-scalengi_session"
                    } else {
                        "scalengi_session"
                    },
                    if self.secure || v.starts_with("__Host-scalengi_session=") {
                        "; Secure"
                    } else {
                        ""
                    }
                ));
                continue;
            }
            if !attrs.iter().any(|s| s == "httponly")
                || !attrs.iter().any(|s| s == "path=/")
                || !attrs
                    .iter()
                    .any(|s| s == "samesite=lax" || s == "samesite=strict")
                || attrs.iter().any(|s| s.starts_with("domain="))
                || (self.secure
                    && (!v.starts_with("__Host-scalengi_session=")
                        || !attrs.iter().any(|s| s == "secure")))
            {
                return Err(Error::new(503, "UNSAFE_IDENTITY_COOKIE"));
            }
            cookies.push(v.to_owned());
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let c = chunk.map_err(|_| unavailable())?;
            if bytes.len() + c.len() > limit {
                return Err(unavailable());
            }
            bytes.extend_from_slice(&c);
        }
        let payload = if bytes.is_empty() || location.is_some() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).map_err(|_| unavailable())?
        };
        Ok(Relay {
            status,
            payload,
            cookies,
            location,
        })
    }
    pub async fn session(&self, raw: &str) -> Result<Session> {
        if cookie(raw, self.secure).is_empty() {
            return Err(Error::new(401, "UNAUTHORIZED"));
        }
        let r = self.call("/api/auth/me", "GET", raw, "", "", None).await?;
        if [401, 403].contains(&r.status) {
            return Err(Error::new(401, "UNAUTHORIZED"));
        }
        if r.status != 200 {
            return Err(Error::new(503, "IDENTITY_UNAVAILABLE"));
        }
        let mut s = self.validate_session(r.payload)?;
        s.cookies = r.cookies;
        Ok(s)
    }
    pub fn validate_session(&self, payload: Value) -> Result<Session> {
        // The provider also returns roles and authentication metadata. Like the public
        // contract's object projection, expose only its supported fields; its admin role
        // must never become a platform authorization. Validate the projected values.
        let mut s: Session =
            serde_json::from_value(payload).map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
        s.user.display_name = s.user.display_name.trim().to_owned();
        self.protocol
            .validate("identitySession", &serde_json::to_value(&s)?)
            .map_err(|_| Error::new(503, "IDENTITY_UNAVAILABLE"))?;
        if !s.user.is_active
            || s.csrf_token.len() < 16
            || s.csrf_token.len() > 512
            || !["standard", "demo"].contains(&s.installation_profile.as_str())
        {
            return Err(Error::new(503, "IDENTITY_UNAVAILABLE"));
        }
        Ok(s)
    }
    pub async fn ready(&self) -> Result<()> {
        let r = self
            .call("/api/auth/bootstrap", "GET", "", "", "", None)
            .await?;
        if r.status != 200 || !r.payload["hasAccounts"].is_boolean() {
            return Err(Error::new(503, "IDENTITY_UNAVAILABLE"));
        }
        Ok(())
    }
}
