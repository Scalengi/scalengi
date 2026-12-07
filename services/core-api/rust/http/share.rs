//! What one account may hold at the same time of a resource the
//! whole process shares (large bodies in memory, live streams). Counted in this process.
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use uuid::Uuid;

/// How many of a resource each account holds, against a fixed share.
pub(super) struct Shares {
    each: usize,
    held: LazyLock<Mutex<HashMap<Uuid, usize>>>,
}

/// One unit held by an account; given back when dropped.
pub(super) struct Share {
    of: &'static Shares,
    account: Uuid,
}

impl Shares {
    pub(super) const fn new(each: usize) -> Self {
        Self {
            each,
            held: LazyLock::new(|| Mutex::new(HashMap::new())),
        }
    }
    /// One more unit for `account`, or `None` when its share is used up.
    pub(super) fn take(&'static self, account: Uuid) -> Option<Share> {
        let mut held = self.held.lock().ok()?;
        let count = held.entry(account).or_insert(0);
        if *count >= self.each {
            return None;
        }
        *count += 1;
        Some(Share { of: self, account })
    }
}

impl Drop for Share {
    fn drop(&mut self) {
        let Ok(mut held) = self.of.held.lock() else {
            return;
        };
        let Some(count) = held.get_mut(&self.account) else {
            return;
        };
        *count = count.saturating_sub(1);
        if *count == 0 {
            held.remove(&self.account);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Shares;

    static TWO: Shares = Shares::new(2);

    #[test]
    fn an_account_holds_its_share_and_no_more() {
        let account = uuid::Uuid::new_v4();
        let first = TWO.take(account);
        let second = TWO.take(account);
        assert!(first.is_some() && second.is_some());
        assert!(TWO.take(account).is_none());
        // Another account is not affected, and a unit given back can be taken again.
        assert!(TWO.take(uuid::Uuid::new_v4()).is_some());
        drop(first);
        assert!(TWO.take(account).is_some());
    }
}
