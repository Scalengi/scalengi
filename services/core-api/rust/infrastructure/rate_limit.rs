//! Counters of a Core process that runs without a workspace (no database configured).
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

pub(crate) const WINDOW: Duration = Duration::from_secs(60);
const SWEEP_INTERVAL: Duration = Duration::from_secs(1);
const MAX_ENTRIES: usize = 100_000;

pub(crate) struct Fallback {
    entries: HashMap<String, (Instant, u32)>,
    swept: Instant,
}

impl Fallback {
    pub fn new(now: Instant) -> Self {
        Self {
            entries: HashMap::new(),
            swept: now,
        }
    }

    /// Saturation refuses untracked requests instead of bypassing their protection.
    pub fn consume(&mut self, key: String, max: u32, now: Instant) -> bool {
        if now.duration_since(self.swept) >= SWEEP_INTERVAL {
            self.entries
                .retain(|_, (start, _)| now.duration_since(*start) < WINDOW);
            self.swept = now;
        }
        if let Some((start, count)) = self.entries.get_mut(&key) {
            if now.duration_since(*start) >= WINDOW {
                *start = now;
                *count = 0;
            }
            if *count >= max {
                return false;
            }
            *count += 1;
            return true;
        }
        if max == 0 || self.entries.len() >= MAX_ENTRIES {
            return false;
        }
        self.entries.insert(key, (now, 1));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{Fallback, MAX_ENTRIES, WINDOW};
    use std::time::{Duration, Instant};

    #[test]
    fn counts_each_key_within_its_window() {
        let now = Instant::now();
        let mut limits = Fallback::new(now);
        assert!(limits.consume("a".into(), 2, now));
        assert!(limits.consume("a".into(), 2, now));
        assert!(!limits.consume("a".into(), 2, now));
        assert!(limits.consume("b".into(), 2, now));
        assert!(limits.consume("a".into(), 2, now + WINDOW));
    }

    #[test]
    fn a_saturated_table_refuses_untracked_requests() {
        let now = Instant::now();
        let mut limits = Fallback::new(now);
        for index in 0..MAX_ENTRIES {
            assert!(limits.consume(format!("flood:{index}"), 1, now));
        }
        assert!(!limits.consume("login:legitimate".into(), 1, now));
        assert!(!limits.consume("login:legitimate".into(), 1, now));
        assert!(!limits.consume("flood:0".into(), 1, now));
    }

    #[test]
    fn expired_entries_free_the_table() {
        let now = Instant::now();
        let mut limits = Fallback::new(now);
        for index in 0..MAX_ENTRIES {
            limits.consume(format!("flood:{index}"), 1, now);
        }
        let later = now + WINDOW + Duration::from_secs(1);
        limits.consume("fresh".into(), 1, later);
        assert_eq!(limits.entries.len(), 1);
    }
}
