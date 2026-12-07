//! Latest published release of the platform (ADR 0037): one anonymous GET to the
//! public releases API of the configured repository. Nothing about the instance is sent:
//! no version, no origin, no identifier, no cookie or token. Bounded and redirect-limited.
use crate::error::{Error, Result};
use reqwest::{StatusCode, Url, header};
use serde_json::Value;
use std::time::Duration;

/// Validated settings; `None` in the configuration when the check is turned off.
#[derive(Clone, Debug)]
pub(crate) struct ReleaseSettings {
    /// Base of the releases API, `https://api.github.com` by default.
    pub api: Url,
    /// `owner/name` of the public repository that publishes the releases.
    pub repository: String,
    pub interval: Duration,
    /// Upgrade procedure shown next to the release notes.
    pub guide: String,
}
pub(crate) const DEFAULT_API: &str = "https://api.github.com";
pub(crate) const DEFAULT_REPOSITORY: &str = "Scalengi/scalengi";
pub(crate) const DEFAULT_HOURS: u64 = 12;
const MAXIMUM_BODY: usize = 1_000_000;

impl ReleaseSettings {
    /// `owner/name`, each part limited to the characters a repository name may hold.
    pub fn repository_name(value: &str) -> Result<String> {
        let valid = |part: &str| {
            (1..=100).contains(&part.len())
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        };
        match value.trim().split_once('/') {
            Some((owner, name)) if valid(owner) && valid(name) => Ok(format!("{owner}/{name}")),
            _ => Err(Error::invalid()),
        }
    }
    /// An origin (no path, query or credentials); HTTPS in production.
    pub fn api(value: &str, production: bool) -> Result<Url> {
        let url = Url::parse(value.trim()).map_err(|_| Error::invalid())?;
        if !["http", "https"].contains(&url.scheme())
            || production && url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(Error::invalid());
        }
        Ok(url)
    }
    /// A link shown to administrators: HTTP(S), bounded, HTTPS in production.
    pub fn link(value: &str, production: bool) -> Result<String> {
        let url = Url::parse(value.trim()).map_err(|_| Error::invalid())?;
        if !["http", "https"].contains(&url.scheme())
            || production && url.scheme() != "https"
            || url.host_str().is_none()
            || url.as_str().len() > 2000
        {
            return Err(Error::invalid());
        }
        Ok(url.to_string())
    }
}

/// A release read from the API: its tag and the page of its release notes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Published {
    pub tag: String,
    pub notes: String,
}

pub(crate) struct ReleaseSource {
    client: reqwest::Client,
    endpoint: Url,
    production: bool,
}
impl ReleaseSource {
    pub fn new(settings: &ReleaseSettings, production: bool) -> Result<Self> {
        let host = settings.api.host_str().map(str::to_owned);
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .connect_timeout(Duration::from_secs(4))
            // A renamed or transferred repository answers with a redirect on the same API.
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() < 3
                    && attempt.url().scheme() == "https"
                    && attempt.url().host_str().map(str::to_owned) == host
                {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .map_err(|_| Error::internal())?;
        let endpoint = settings
            .api
            .join(&format!("repos/{}/releases/latest", settings.repository))
            .map_err(|_| Error::invalid())?;
        Ok(Self {
            client,
            endpoint,
            production,
        })
    }
    /// The latest release (drafts and pre-releases are not part of it), or `None` when the
    /// repository publishes none yet. Any other answer is an error, without details.
    pub async fn latest(&self) -> Result<Option<Published>> {
        let unavailable = || Error::new(503, "RELEASES_UNAVAILABLE");
        let mut response = self
            .client
            .get(self.endpoint.clone())
            .header(header::ACCEPT, "application/vnd.github+json")
            // The API refuses requests without an agent; this one names the product only.
            .header(header::USER_AGENT, "Scalengi")
            .send()
            .await
            .map_err(|_| unavailable())?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !response.status().is_success() {
            return Err(unavailable());
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if body.len() + chunk.len() > MAXIMUM_BODY {
                return Err(unavailable());
            }
            body.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&body).map_err(|_| unavailable())?;
        Self::read(&value, self.production).map(Some)
    }
    /// Only the tag and the notes page are kept; a draft or pre-release is refused.
    pub fn read(value: &Value, production: bool) -> Result<Published> {
        let invalid = || Error::new(503, "RELEASES_UNAVAILABLE");
        if value["draft"] == true || value["prerelease"] == true {
            return Err(invalid());
        }
        let tag = value["tag_name"].as_str().ok_or_else(invalid)?;
        if tag.is_empty() || tag.len() > 64 {
            return Err(invalid());
        }
        let notes = value["html_url"].as_str().ok_or_else(invalid)?;
        let notes = ReleaseSettings::link(notes, production).map_err(|_| invalid())?;
        Ok(Published {
            tag: tag.to_owned(),
            notes,
        })
    }
}
