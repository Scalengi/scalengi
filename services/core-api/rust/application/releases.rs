//! Release check (ADR 0037): the server compares its build version with the latest
//! published release, periodically, and publishes one `release.available` notification per
//! newer version for the members holding `updates.read`.
use crate::{
    domain::releases::{Version, newer},
    error::Result,
    infrastructure::{
        database::PgPool,
        releases::{Published, ReleaseSettings, ReleaseSource},
    },
    modules::notifications::public as notifications,
};
use serde_json::{Value, json};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio::sync::watch;

/// Kind and permission of the only notification published so far.
pub(crate) const RELEASE_KIND: &str = "release.available";
pub(crate) const UPDATES_PERMISSION: &str = "updates.read";
/// Version of this build, the one an administrator installed.
pub(crate) const INSTALLED: &str = env!("CARGO_PKG_VERSION");

#[derive(Default)]
struct Known {
    latest: Option<Published>,
    checked_at: Option<String>,
}

/// Shared by the check task and the requests; the last answer is kept in memory only.
pub(crate) struct Releases {
    installed: String,
    settings: Option<ReleaseSettings>,
    source: Option<ReleaseSource>,
    known: RwLock<Known>,
}
impl Releases {
    pub fn new(settings: Option<ReleaseSettings>, production: bool) -> Result<Self> {
        Self::with_installed(INSTALLED, settings, production)
    }
    pub fn with_installed(
        installed: &str,
        settings: Option<ReleaseSettings>,
        production: bool,
    ) -> Result<Self> {
        let source = settings
            .as_ref()
            .map(|settings| ReleaseSource::new(settings, production))
            .transpose()?;
        Ok(Self {
            installed: installed.to_owned(),
            settings,
            source,
            known: RwLock::default(),
        })
    }
    /// A release notification is current while its version is newer than this build:
    /// once the instance is updated, it no longer shows.
    pub fn current(&self, notification: &Value) -> bool {
        notification["kind"] != RELEASE_KIND
            || notification["data"]["version"]
                .as_str()
                .is_some_and(|version| newer(&self.installed, version))
    }
    /// What the settings page shows: installed version, last known release, check state.
    pub fn status(&self) -> Value {
        let known = self
            .known
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let latest = known.latest.as_ref();
        let version = latest.and_then(|release| version_of(&release.tag));
        json!({
            "installed": self.installed,
            "checks": if self.settings.is_some() { "enabled" } else { "disabled" },
            "repository": self.settings.as_ref().map(|s| s.repository.clone()),
            "checkedAt": known.checked_at,
            "latest": version,
            "updateAvailable": version.as_deref().is_some_and(|v| newer(&self.installed, v)),
            "releaseUrl": latest.map(|release| release.notes.clone()),
            "guideUrl": self.settings.as_ref().map(|s| s.guide.clone()),
        })
    }
    /// One check now, then one per interval until shutdown. A failure is logged without
    /// details and retried at the next interval; it never stops the server.
    pub fn watch(
        self: Arc<Self>,
        pool: PgPool,
        mut stop: watch::Receiver<bool>,
    ) -> Option<tokio::task::JoinHandle<()>> {
        let interval = self.settings.as_ref()?.interval;
        Some(tokio::spawn(async move {
            loop {
                // Shutdown never waits for the releases API.
                tokio::select! {
                    checked = self.check(&pool) => if checked.is_err() {
                        tracing::warn!("Release check unavailable; retried at the next interval");
                    },
                    _ = stop.changed() => return,
                }
                tokio::select! {
                    _ = tokio::time::sleep(interval.max(Duration::from_secs(60))) => {}
                    _ = stop.changed() => return,
                }
            }
        }))
    }
    pub async fn check(&self, pool: &PgPool) -> Result<()> {
        let Some(source) = &self.source else {
            return Ok(());
        };
        let latest = source.latest().await?;
        let mut tx = notifications::publisher(pool).await?;
        if let Some(release) = &latest
            && let Some(version) = version_of(&release.tag)
            && newer(&self.installed, &version)
        {
            let guide = self.settings.as_ref().map(|s| s.guide.as_str());
            notifications::publish(
                &mut tx,
                &notifications::Notice {
                    kind: RELEASE_KIND,
                    subject: &version,
                    title: &format!("Scalengi {version}"),
                    link: Some(&release.notes),
                    data: json!({
                        "version": version,
                        "releaseUrl": release.notes,
                        "guideUrl": guide,
                    }),
                    permission: UPDATES_PERMISSION,
                },
            )
            .await?;
        }
        let checked_at =
            crate::infrastructure::database::one(&mut tx, "SELECT clock_timestamp() AS at", &[])
                .await?["at"]
                .as_str()
                .map(str::to_owned);
        tx.commit().await?;
        let mut known = self
            .known
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        known.latest = latest;
        known.checked_at = checked_at;
        Ok(())
    }
}

/// The normalized version of a release tag (`v0.2.0` → `0.2.0`); a pre-release or an
/// unreadable tag is never announced.
pub(crate) fn version_of(tag: &str) -> Option<String> {
    let version = Version::parse(tag)?;
    if version.is_prerelease() {
        return None;
    }
    Some(tag.trim().trim_start_matches('v').to_owned())
}
