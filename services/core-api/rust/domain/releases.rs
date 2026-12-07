//! Release versions: `MAJOR.MINOR.PATCH`, an optional leading `v` and an optional
//! pre-release (`-rc.3`, `-alpha.14`). No network, no clock: the comparison alone.
use std::cmp::Ordering;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Version {
    core: [u64; 3],
    pre: Vec<Identifier>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
enum Identifier {
    Number(u64),
    Text(String),
}

impl Version {
    /// `None` for anything else than a plain release version; build metadata is refused,
    /// so that a tag name never smuggles an arbitrary string into a notification.
    pub fn parse(value: &str) -> Option<Self> {
        let value = value.trim();
        let value = value.strip_prefix('v').unwrap_or(value);
        if value.is_empty() || value.len() > 64 {
            return None;
        }
        let (core, pre) = match value.split_once('-') {
            Some((core, pre)) => (core, Some(pre)),
            None => (value, None),
        };
        let mut numbers = [0u64; 3];
        let mut parts = core.split('.');
        for slot in &mut numbers {
            *slot = number(parts.next()?)?;
        }
        if parts.next().is_some() {
            return None;
        }
        let pre = match pre {
            None => Vec::new(),
            Some(pre) => pre
                .split('.')
                .map(|part| {
                    if part.is_empty()
                        || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    {
                        None
                    } else if part.bytes().all(|c| c.is_ascii_digit()) {
                        number(part).map(Identifier::Number)
                    } else {
                        Some(Identifier::Text(part.to_owned()))
                    }
                })
                .collect::<Option<Vec<_>>>()?,
        };
        Some(Self { core: numbers, pre })
    }
    /// A pre-release precedes its release (`1.0.0-rc.1` < `1.0.0`).
    pub fn is_prerelease(&self) -> bool {
        !self.pre.is_empty()
    }
}

/// Digits only, without a leading zero (except `0` itself).
fn number(part: &str) -> Option<u64> {
    if part.is_empty()
        || !part.bytes().all(|c| c.is_ascii_digit())
        || part.len() > 1 && part.starts_with('0')
    {
        return None;
    }
    part.parse().ok()
}

impl Ord for Identifier {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a.cmp(b),
            (Self::Number(_), Self::Text(_)) => Ordering::Less,
            (Self::Text(_), Self::Number(_)) => Ordering::Greater,
            (Self::Text(a), Self::Text(b)) => a.cmp(b),
        }
    }
}
impl PartialOrd for Identifier {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        self.core
            .cmp(&other.core)
            .then_with(|| match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => Ordering::Equal,
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => self.pre.cmp(&other.pre),
            })
    }
}
impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Whether `latest` (a published release) is newer than the `installed` build.
/// Unreadable versions never announce anything.
pub fn newer(installed: &str, latest: &str) -> bool {
    match (Version::parse(installed), Version::parse(latest)) {
        (Some(installed), Some(latest)) => latest > installed,
        _ => false,
    }
}
