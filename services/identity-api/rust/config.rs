use std::{env, fs, net::SocketAddr};

use serde::Serialize;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallationProfile {
    #[default]
    Standard,
    Demo,
}

impl InstallationProfile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Demo => "demo",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "standard" => Ok(Self::Standard),
            "demo" => Ok(Self::Demo),
            _ => Err("SCALENGI_INSTALLATION_PROFILE doit valoir standard ou demo".into()),
        }
    }
}

#[derive(Clone)]
pub struct DemoAdminConfig {
    pub email: String,
    pub display_name: String,
}

impl DemoAdminConfig {
    pub fn from_env(profile: InstallationProfile) -> Result<Option<Self>, String> {
        let email = optional("SCALENGI_DEMO_ADMIN_EMAIL");
        let display_name = optional("SCALENGI_DEMO_ADMIN_DISPLAY_NAME")
            .unwrap_or_else(|| "Administrateur démo".into());
        let demo_admin = email.map(|email| Self {
            email,
            display_name,
        });
        if profile != InstallationProfile::Demo && demo_admin.is_some() {
            return Err(
                "les identifiants SCALENGI_DEMO_ADMIN_* sont réservés au profil demo".into(),
            );
        }
        Ok(demo_admin)
    }
}

#[derive(Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub database_url: String,
    pub allowed_origins: Vec<String>,
    pub cookie_secure: bool,
    pub session_lifetime_seconds: i64,
    pub oidc: Option<OidcConfig>,
    pub oidc_client_secret: Option<String>,
    pub installation_profile: InstallationProfile,
    pub installation_profile_explicit: bool,
    /// Operator secret that alone can claim the first administrator account.
    pub bootstrap_token: Option<String>,
    /// Encrypts the second factor secrets. Without it nobody can set one up.
    pub encryption_key: Option<crate::second_factor::Key>,
}

#[cfg(test)]
pub const TEST_BOOTSTRAP_TOKEN: &str = "test-installation-token-for-dedicated-fixtures";

#[derive(Clone)]
pub struct OidcConfig {
    pub issuer_url: String,
    pub client_id: String,
    pub client_secret: String,
    pub redirect_url: String,
    pub provider_name: String,
    pub allowed_domains: Vec<String>,
    pub allow_any_domain: bool,
    pub jit_provisioning: bool,
    pub local_login_enabled: bool,
    pub require_verified_email: bool,
    pub bootstrap_admin_email: Option<String>,
    pub end_session_url: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let raw_installation_profile = optional("SCALENGI_INSTALLATION_PROFILE");
        let installation_profile_explicit = raw_installation_profile.is_some();
        let installation_profile = raw_installation_profile
            .as_deref()
            .map(InstallationProfile::parse)
            .transpose()?
            .unwrap_or_default();
        let bind = env::var("SCALENGI_AUTH_BIND")
            .unwrap_or_else(|_| "127.0.0.1:8787".into())
            .parse()
            .map_err(|error| format!("SCALENGI_AUTH_BIND invalide: {error}"))?;
        let database_url = database_url_from_env()?;
        validate_database_url(&database_url)?;
        let allowed_origins = required("SCALENGI_AUTH_ALLOWED_ORIGINS")?
            .split(',')
            .map(str::trim)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        // `auto`, for the one-machine compose.yml: Secure as soon as every origin is HTTPS.
        let cookie_secure = if optional("SCALENGI_AUTH_COOKIE_SECURE").as_deref() == Some("auto") {
            https_only(&allowed_origins)
        } else {
            parse_bool("SCALENGI_AUTH_COOKIE_SECURE", true)?
        };
        let private_network = parse_bool("SCALENGI_AUTH_PRIVATE_NETWORK", false)?;
        validate_transport(bind, &allowed_origins, cookie_secure, private_network)?;
        let session_lifetime_seconds = env::var("SCALENGI_AUTH_SESSION_HOURS")
            .unwrap_or_else(|_| "8".into())
            .parse::<i64>()
            .map_err(|error| format!("SCALENGI_AUTH_SESSION_HOURS invalide: {error}"))?
            .clamp(1, 168)
            * 3600;
        let oidc_client_secret = optional("SCALENGI_OIDC_CLIENT_SECRET");
        let oidc = if parse_bool("SCALENGI_OIDC_ENABLED", false)? {
            let allowed_domains = csv("SCALENGI_OIDC_ALLOWED_DOMAINS")
                .into_iter()
                .map(|domain| domain.to_ascii_lowercase())
                .collect::<Vec<_>>();
            let allow_any_domain = parse_bool("SCALENGI_OIDC_ALLOW_ANY_DOMAIN", false)?;
            if allowed_domains.is_empty() && !allow_any_domain {
                return Err("SCALENGI_OIDC_ALLOWED_DOMAINS est requis quand OIDC est activé (ou définissez explicitement SCALENGI_OIDC_ALLOW_ANY_DOMAIN=true)".into());
            }
            let local_login_enabled = parse_bool("SCALENGI_OIDC_LOCAL_LOGIN_ENABLED", true)?;
            let bootstrap_admin_email = optional("SCALENGI_OIDC_BOOTSTRAP_ADMIN_EMAIL")
                .map(|value| value.to_ascii_lowercase());
            if !local_login_enabled && bootstrap_admin_email.is_none() {
                return Err("SCALENGI_OIDC_BOOTSTRAP_ADMIN_EMAIL est requis lorsque la connexion locale est désactivée".into());
            }
            Some(OidcConfig {
                issuer_url: required("SCALENGI_OIDC_ISSUER_URL")?,
                client_id: required("SCALENGI_OIDC_CLIENT_ID")?,
                client_secret: oidc_client_secret.clone().ok_or_else(|| {
                    "SCALENGI_OIDC_CLIENT_SECRET est requis quand OIDC est activé".to_owned()
                })?,
                redirect_url: required("SCALENGI_OIDC_REDIRECT_URL")?,
                provider_name: env::var("SCALENGI_OIDC_PROVIDER_NAME")
                    .unwrap_or_else(|_| "SSO d’entreprise".into()),
                allowed_domains,
                allow_any_domain,
                jit_provisioning: parse_bool("SCALENGI_OIDC_JIT_PROVISIONING", false)?,
                local_login_enabled,
                require_verified_email: parse_bool("SCALENGI_OIDC_REQUIRE_VERIFIED_EMAIL", true)?,
                bootstrap_admin_email,
                end_session_url: optional("SCALENGI_OIDC_END_SESSION_URL"),
            })
        } else {
            None
        };
        if installation_profile == InstallationProfile::Demo
            && oidc
                .as_ref()
                .is_some_and(|configuration| !configuration.local_login_enabled)
        {
            return Err("le profil demo exige que la connexion locale reste activée".into());
        }
        let bootstrap_token = secret_from_env("SCALENGI_AUTH_BOOTSTRAP_TOKEN")?;
        if bootstrap_token
            .as_deref()
            .is_some_and(|token| token.len() < 32)
        {
            return Err(
                "SCALENGI_AUTH_BOOTSTRAP_TOKEN doit contenir au moins 32 caractères".into(),
            );
        }
        let encryption_key = secret_from_env("SCALENGI_AUTH_ENCRYPTION_KEY")?
            .map(|value| {
                crate::second_factor::Key::parse(&value).ok_or(
                    "SCALENGI_AUTH_ENCRYPTION_KEY must be 64 hexadecimal characters (openssl rand -hex 32)",
                )
            })
            .transpose()?;

        Ok(Self {
            bind,
            database_url,
            allowed_origins,
            cookie_secure,
            session_lifetime_seconds,
            oidc,
            oidc_client_secret,
            installation_profile,
            installation_profile_explicit,
            bootstrap_token,
            encryption_key,
        })
    }
}

pub fn demo_admin_password_from_env() -> Result<Option<String>, String> {
    secret_from_env("SCALENGI_DEMO_ADMIN_PASSWORD")
}

/// `SCALENGI_AUTH_DATABASE_URL`, or the owner-only file named by `SCALENGI_AUTH_DATABASE_URL_FILE`.
pub fn database_url_from_env() -> Result<String, String> {
    secret_from_env("SCALENGI_AUTH_DATABASE_URL")?
        .ok_or_else(|| "SCALENGI_AUTH_DATABASE_URL est requis".to_owned())
}

/// Read a secret from `name`, or from the owner-only file named by `{name}_FILE`.
fn secret_from_env(name: &str) -> Result<Option<String>, String> {
    let file_name = format!("{name}_FILE");
    let direct = env::var(name).ok();
    let file = optional(&file_name);
    if direct.is_some() && file.is_some() {
        return Err(format!(
            "configurez soit {name}, soit {file_name}, jamais les deux"
        ));
    }
    if let Some(path) = file {
        let metadata =
            fs::metadata(&path).map_err(|error| format!("{file_name} illisible: {error}"))?;
        if !metadata.is_file() || metadata.len() > 1024 {
            return Err(format!(
                "{file_name} doit être un fichier régulier de 1 Kio maximum"
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err(format!(
                    "{file_name} ne doit être lisible que par son propriétaire (mode 0600)"
                ));
            }
        }
        let secret = fs::read_to_string(&path)
            .map_err(|error| format!("{file_name} illisible: {error}"))?
            .trim_end_matches(['\r', '\n'])
            .to_owned();
        return Ok(Some(secret));
    }
    Ok(direct.filter(|value| !value.is_empty()))
}

fn required(key: &str) -> Result<String, String> {
    optional(key).ok_or_else(|| format!("{key} est requis quand OIDC est activé"))
}

fn optional(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn csv(key: &str) -> Vec<String> {
    optional(key)
        .into_iter()
        .flat_map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .collect()
}

fn parse_bool(key: &str, default: bool) -> Result<bool, String> {
    match env::var(key) {
        Ok(value) if matches!(value.to_ascii_lowercase().as_str(), "1" | "true" | "yes") => {
            Ok(true)
        }
        Ok(value) if matches!(value.to_ascii_lowercase().as_str(), "0" | "false" | "no") => {
            Ok(false)
        }
        Ok(_) => Err(format!("{key} doit valoir true ou false")),
        Err(_) => Ok(default),
    }
}

fn validate_database_url(value: &str) -> Result<(), String> {
    let url =
        oauth2::reqwest::Url::parse(value).map_err(|_| "SCALENGI_AUTH_DATABASE_URL invalide")?;
    if !matches!(url.scheme(), "postgres" | "postgresql")
        || url.host_str().is_none()
        || url.path().len() < 2
    {
        return Err("SCALENGI_AUTH_DATABASE_URL doit désigner une base PostgreSQL".into());
    }
    Ok(())
}

fn https_only(origins: &[String]) -> bool {
    origins.iter().all(|origin| origin.starts_with("https://"))
}

/// Plain HTTP stays on loopback, except inside a private container network
/// (`SCALENGI_AUTH_PRIVATE_NETWORK`): the service is then reachable only from the
/// Core on that network, and the operator may name a plain HTTP origin of the local
/// network (`SCALENGI_URL` of the one-machine `compose.yml`). `Secure` cookies, the
/// default and the production setting, always require HTTPS.
fn validate_transport(
    bind: SocketAddr,
    origins: &[String],
    secure: bool,
    private_network: bool,
) -> Result<(), String> {
    if !secure && !private_network && !bind.ip().is_loopback() {
        return Err("cookies non sécurisés limités au loopback de développement".into());
    }
    for origin in origins {
        let url = oauth2::reqwest::Url::parse(origin).map_err(|_| "origine d'identité invalide")?;
        if url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
            || url.origin().ascii_serialization() != *origin
            || (secure && url.scheme() != "https")
            || (!secure
                && !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
                && !(private_network && url.scheme() == "http"))
        {
            return Err(if private_network && !secure {
                "SCALENGI_URL must be an exact http:// address, without path or trailing slash (http://192.168.1.50:8080); for HTTPS, set SCALENGI_DOMAIN instead".into()
            } else {
                "origine exacte HTTPS requise, ou loopback de développement".into()
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod storage_config_tests {
    use super::*;
    #[test]
    fn contract_database_and_transport_fail_closed_without_disclosing_values() {
        assert!(
            validate_database_url("postgresql://identity_app:private@127.0.0.1/scalengi_identity")
                .is_ok()
        );
        for url in [
            "sqlite:private",
            "postgresql://localhost/",
            "private_secret",
        ] {
            assert!(validate_database_url(url).is_err());
        }
        assert!(
            validate_transport(
                "0.0.0.0:8788".parse().unwrap(),
                &["https://app.example.com".into()],
                true,
                false
            )
            .is_ok()
        );
        assert!(
            validate_transport(
                "127.0.0.1:8788".parse().unwrap(),
                &["http://127.0.0.1:8090".into()],
                false,
                false
            )
            .is_ok()
        );
        assert!(
            validate_transport(
                "0.0.0.0:8788".parse().unwrap(),
                &["http://localhost:8080".into()],
                false,
                true
            )
            .is_ok()
        );
        assert!(https_only(&["https://scalengi.example.org".into()]));
        assert!(!https_only(&["http://192.168.1.50:8080".into()]));
        assert!(!https_only(&[
            "https://scalengi.example.org".into(),
            "http://scalengi.example.org".into()
        ]));
        // The one-machine install: plain HTTP on the local network, named by the operator.
        for origin in ["http://192.168.1.50:8080", "http://scalengi.lan:8080"] {
            let check = |secure, private_network| {
                validate_transport(
                    "0.0.0.0:8788".parse().unwrap(),
                    &[origin.into()],
                    secure,
                    private_network,
                )
            };
            assert!(check(false, true).is_ok());
            assert!(check(false, false).is_err());
            // Secure cookies, as in production: never plain HTTP.
            assert!(check(true, true).is_err());
            assert!(check(true, false).is_err());
        }
        for origin in [
            "http://192.168.1.50:8080/",
            "http://192.168.1.50:8080/app",
            "http://user@192.168.1.50:8080",
            "https://scalengi.example.com",
            "ftp://192.168.1.50",
            "192.168.1.50:8080",
        ] {
            assert!(
                validate_transport(
                    "0.0.0.0:8788".parse().unwrap(),
                    &[origin.into()],
                    false,
                    true
                )
                .is_err()
            );
        }
        for (bind, origin, secure) in [
            ("0.0.0.0:8788", "http://127.0.0.1:8090", false),
            ("127.0.0.1:8788", "http://evil.example", false),
            ("0.0.0.0:8788", "https://app.example.com/path", true),
            ("0.0.0.0:8788", "http://app.example.com", true),
        ] {
            assert!(
                validate_transport(bind.parse().unwrap(), &[origin.into()], secure, false).is_err()
            );
        }
    }
}
