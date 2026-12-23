//! Validate all settings before creating clients or connecting to dependencies.
use crate::{
    error::{Error, Result},
    extension_wire::MINIMUM_SECRET,
    infrastructure::{extensions::Configured, identity::Identity, releases},
};
use std::path::PathBuf;

pub(crate) struct Config {
    pub trusted_proxies: Vec<std::net::IpAddr>,
    /// Host names of trusted proxies, resolved while the server runs.
    pub proxy_names: Vec<String>,
    pub production: bool,
    pub host: String,
    pub port: u16,
    pub database_url: Option<String>,
    pub identity_url: Option<String>,
    pub origin: Option<String>,
    /// Sign-in works at whatever address reaches the Core (`SCALENGI_ANY_ADDRESS`).
    pub any_address: bool,
    pub web_root: Option<PathBuf>,
    /// Organization whose branding the pages served before sign-in take; without
    /// it, the only organization of the instance, if there is just one.
    pub branding_organization: Option<uuid::Uuid>,
    /// Extension services reached through the gateway (ADR 0031).
    pub extensions: Vec<Configured>,
    /// OData sources may use http and loopback (local recipes only).
    pub odata_local: bool,
    /// Key sealing the passwords and tokens of inventory sources.
    pub connector_key: Option<String>,
    /// Release check (ADR 0037); `None` when turned off.
    pub releases: Option<releases::ReleaseSettings>,
    /// Bytes an organization may store; `None` when turned off.
    pub storage_limit: Option<u64>,
    /// Language of the screens before sign-in and of new organizations whose creator
    /// names none (`SCALENGI_DEFAULT_LANGUAGE`, English unless set).
    pub default_locale: &'static str,
}

/// Shipped interface languages (`supportedLocales` in the contracts): the instance may default
/// to any of them, and a new organization offers them all.
pub(crate) const LOCALES: [&str; 4] = ["fr", "en", "es", "de"];
/// Language of a fresh installation.
pub(crate) const DEFAULT_LOCALE: &str = "en";

/// `SCALENGI_DEFAULT_LANGUAGE`: one of the shipped languages, English when unset.
fn default_locale(read: &impl Fn(&str) -> Option<String>) -> Result<&'static str> {
    match read("SCALENGI_DEFAULT_LANGUAGE") {
        None => Ok(DEFAULT_LOCALE),
        Some(value) if value.trim().is_empty() => Ok(DEFAULT_LOCALE),
        Some(value) => LOCALES
            .into_iter()
            .find(|locale| *locale == value.trim().to_ascii_lowercase())
            .ok_or_else(Error::invalid),
    }
}

/// `SCALENGI_UPDATE_CHECK=false` turns the release check off (offline instances). It is on
/// by default, except under `NODE_ENV=test` where a test turns it on explicitly.
fn release_settings(
    read: &impl Fn(&str) -> Option<String>,
    environment: &str,
    production: bool,
) -> Result<Option<releases::ReleaseSettings>> {
    let enabled = match read("SCALENGI_UPDATE_CHECK").as_deref() {
        None => environment != "test",
        Some("true") => true,
        Some("false") => false,
        _ => return Err(Error::invalid()),
    };
    let repo = releases::ReleaseSettings::repository_name(
        &read("SCALENGI_UPDATE_REPOSITORY").unwrap_or_else(|| releases::DEFAULT_REPOSITORY.into()),
    )?;
    let api = releases::ReleaseSettings::api(
        &read("SCALENGI_UPDATE_API_URL").unwrap_or_else(|| releases::DEFAULT_API.into()),
        production,
    )?;
    let hours = match read("SCALENGI_UPDATE_CHECK_HOURS") {
        None => releases::DEFAULT_HOURS,
        Some(value) => value
            .parse::<u64>()
            .ok()
            .filter(|hours| (1..=168).contains(hours))
            .ok_or_else(Error::invalid)?,
    };
    let guide = releases::ReleaseSettings::link(
        &read("SCALENGI_UPDATE_GUIDE_URL").unwrap_or_else(|| {
            format!("https://github.com/{repo}/blob/main/docs/operations/upgrade.md")
        }),
        production,
    )?;
    Ok(enabled.then(|| releases::ReleaseSettings {
        api,
        repository: repo,
        interval: std::time::Duration::from_secs(hours * 3600),
        guide,
    }))
}

/// A value given directly or, for a connection URL holding a password, through the
/// file named by `{name}_FILE` (never both).
fn value_or_file(read: &impl Fn(&str) -> Option<String>, name: &str) -> Result<Option<String>> {
    match (read(name), read(&format!("{name}_FILE"))) {
        (value, None) => Ok(value),
        (None, Some(path)) => Ok(Some(
            std::fs::read_to_string(path)
                .map_err(|_| Error::invalid())?
                .trim()
                .to_owned(),
        )),
        (Some(_), Some(_)) => Err(Error::invalid()),
    }
}

/// A secret given directly or through a file mounted by the orchestrator.
fn secret(read: &impl Fn(&str) -> Option<String>, name: &str) -> Result<String> {
    let value = match (read(name), read(&format!("{name}_FILE"))) {
        (Some(value), None) => value,
        (None, Some(path)) => std::fs::read_to_string(path)
            .map_err(|_| Error::invalid())?
            .trim()
            .to_owned(),
        _ => return Err(Error::invalid()),
    };
    if value.len() < MINIMUM_SECRET || value.len() > 512 || value.chars().any(char::is_whitespace) {
        return Err(Error::invalid());
    }
    Ok(value)
}

/// `SCALENGI_EXTENSIONS=telemetry=http://telemetry:4100`, one secret per extension.
fn extensions(read: &impl Fn(&str) -> Option<String>) -> Result<Vec<Configured>> {
    let Some(list) = read("SCALENGI_EXTENSIONS").filter(|list| !list.trim().is_empty()) else {
        return Ok(Vec::new());
    };
    let mut configured: Vec<Configured> = Vec::new();
    for item in list.split(',') {
        let (id, url) = item.trim().split_once('=').ok_or_else(Error::invalid)?;
        let bytes = id.as_bytes();
        if !(1..=32).contains(&bytes.len())
            || !bytes[0].is_ascii_lowercase()
            || !bytes
                .iter()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
            || configured.iter().any(|known| known.id == id)
        {
            return Err(Error::invalid());
        }
        let name = format!(
            "SCALENGI_EXTENSION_{}_SECRET",
            id.to_ascii_uppercase().replace('-', "_")
        );
        configured.push(Configured {
            id: id.to_owned(),
            url: Identity::validate_url(url)?,
            secret: secret(read, &name)?,
        });
    }
    if configured.len() > 8 {
        return Err(Error::invalid());
    }
    Ok(configured)
}

/// Settings of a standalone extension service.
pub(crate) struct ServiceConfig {
    pub production: bool,
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub secret: String,
}
impl ServiceConfig {
    pub fn parse(read: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let environment = read("NODE_ENV").unwrap_or_else(|| "development".into());
        if !["development", "test", "production"].contains(&environment.as_str()) {
            return Err(Error::invalid());
        }
        let host = read("HOST").unwrap_or_else(|| "127.0.0.1".into());
        let port = read("PORT")
            .unwrap_or_else(|| "4100".into())
            .parse::<u16>()
            .map_err(|_| Error::invalid())?;
        if host.trim().is_empty() || (port == 0 && environment != "test") {
            return Err(Error::invalid());
        }
        let database_url = read("DATABASE_URL").ok_or_else(Error::invalid)?;
        let parsed = reqwest::Url::parse(&database_url).map_err(|_| Error::invalid())?;
        if !["postgres", "postgresql"].contains(&parsed.scheme())
            || parsed.host_str().is_none()
            || parsed.path() == "/"
        {
            return Err(Error::invalid());
        }
        Ok(Self {
            production: environment == "production",
            host,
            port,
            database_url,
            secret: secret(&read, "SCALENGI_EXTENSION_SECRET")?,
        })
    }
}
/// A host name, never a mistyped address: it has at least one letter.
fn proxy_name(value: &str) -> bool {
    value.len() <= 253
        && value.bytes().any(|b| b.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}
impl Config {
    pub fn parse(read: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let environment = read("NODE_ENV").unwrap_or_else(|| "development".into());
        let origin = read("PUBLIC_ORIGIN");
        // `auto`, for the one-machine compose.yml: production as soon as the address is HTTPS.
        let environment = if environment == "auto" {
            let https = origin.as_deref().is_some_and(|o| o.starts_with("https://"));
            if https { "production" } else { "development" }.to_owned()
        } else {
            environment
        };
        if !["development", "test", "production"].contains(&environment.as_str()) {
            return Err(Error::invalid());
        }
        let production = environment == "production";
        // Addresses, or the name of a proxy container whose address changes at each start.
        let (mut trusted_proxies, mut proxy_names) = (Vec::new(), Vec::new());
        for entry in read("TRUSTED_PROXY_IPS")
            .iter()
            .flat_map(|list| list.split(','))
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
        {
            match entry.parse::<std::net::IpAddr>() {
                Ok(ip) if ip.is_unspecified() || ip.is_multicast() => {
                    return Err(Error::invalid());
                }
                Ok(ip) => trusted_proxies.push(ip),
                Err(_) if proxy_name(entry) => proxy_names.push(entry.to_owned()),
                Err(_) => return Err(Error::invalid()),
            }
        }
        if trusted_proxies.len() + proxy_names.len() > 32 {
            return Err(Error::invalid());
        }
        // Behind a reverse proxy, every client then shares the proxy's address and its
        // sign-in envelope: say so where the operator looks.
        if production && trusted_proxies.is_empty() && proxy_names.is_empty() {
            tracing::warn!(
                "TRUSTED_PROXY_IPS is empty: behind a reverse proxy, all clients share one address and one sign-in budget"
            );
        }
        let host = read("HOST").unwrap_or_else(|| "127.0.0.1".into());
        let port = read("PORT")
            .unwrap_or_else(|| "4000".into())
            .parse::<u16>()
            .map_err(|_| Error::invalid())?;
        if host.trim().is_empty() || (port == 0 && environment != "test") {
            return Err(Error::invalid());
        }
        let database_url = value_or_file(&read, "DATABASE_URL")?;
        let identity_url = read("IDENTITY_URL");
        // One Core process holds the collaboration state: a setting that asks for several
        // processes sharing it is refused rather than silently ignored.
        if read("REDIS_URL").is_some()
            || !matches!(
                read("SCALENGI_MULTI_INSTANCE").as_deref(),
                None | Some("false")
            )
        {
            return Err(Error::invalid());
        }
        let configured = [
            database_url.is_some(),
            identity_url.is_some(),
            origin.is_some(),
        ]
        .into_iter()
        .filter(|v| *v)
        .count();
        if configured != 0 && configured != 3 {
            return Err(Error::invalid());
        }
        if let Some(url) = &database_url {
            let parsed = reqwest::Url::parse(url).map_err(|_| Error::invalid())?;
            if !["postgres", "postgresql"].contains(&parsed.scheme())
                || parsed.host_str().is_none()
                || parsed.path() == "/"
            {
                return Err(Error::invalid());
            }
        }
        if let Some(url) = &identity_url {
            Identity::validate_url(url)?;
        }
        if let Some(origin) = &origin {
            let parsed = reqwest::Url::parse(origin).map_err(|_| Error::invalid())?;
            if !["http", "https"].contains(&parsed.scheme())
                || parsed.origin().ascii_serialization() != *origin
                || production && parsed.scheme() != "https"
            {
                return Err(Error::invalid());
            }
        }
        let web_root = read("WEB_ROOT").map(PathBuf::from);
        if web_root.as_ref().is_some_and(|p| !p.is_absolute()) {
            return Err(Error::invalid());
        }
        let branding_organization = read("SCALENGI_BRANDING_ORGANIZATION")
            .filter(|value| !value.trim().is_empty())
            .map(|value| uuid::Uuid::parse_str(value.trim()).map_err(|_| Error::invalid()))
            .transpose()?;
        let extensions = extensions(&read)?;
        let releases = release_settings(&read, &environment, production)?;
        // A gateway without sessions and organizations would have nothing to check.
        if !extensions.is_empty() && configured != 3 {
            return Err(Error::invalid());
        }
        // The one-machine install, opened by its IP address or name. An HTTPS origin, which
        // production requires, is always exact: the setting has no effect on it.
        let any_address = match read("SCALENGI_ANY_ADDRESS").as_deref() {
            None | Some("" | "0" | "false") => false,
            Some("1" | "true") => {
                !production && origin.as_deref().is_some_and(|o| o.starts_with("http://"))
            }
            _ => return Err(Error::invalid()),
        };
        let odata_local = match read("SCALENGI_ODATA_ALLOW_LOCAL").as_deref() {
            None | Some("0" | "false") => false,
            Some("1" | "true") if !production => true,
            _ => return Err(Error::invalid()),
        };
        let connector_key = match (
            read("SCALENGI_CONNECTOR_KEY"),
            read("SCALENGI_CONNECTOR_KEY_FILE"),
        ) {
            (None, None) => None,
            (Some(value), None) => Some(value),
            (None, Some(path)) => Some(
                std::fs::read_to_string(path)
                    .map_err(|_| Error::invalid())?
                    .trim()
                    .to_owned(),
            ),
            _ => return Err(Error::invalid()),
        };
        if let Some(key) = &connector_key {
            crate::infrastructure::secrets::SecretBox::parse(key)?;
        }
        let storage_limit = crate::application::storage::limit(read("SCALENGI_STORAGE_QUOTA_MB"))?;
        let default_locale = default_locale(&read)?;
        Ok(Self {
            trusted_proxies,
            proxy_names,
            production,
            host,
            port,
            database_url,
            identity_url,
            origin,
            any_address,
            web_root,
            branding_organization,
            extensions,
            odata_local,
            connector_key,
            releases,
            storage_limit,
            default_locale,
        })
    }
}
