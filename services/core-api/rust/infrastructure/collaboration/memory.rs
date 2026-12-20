//! Single-instance presence and protection counters. Durable state remains in PostgreSQL.
use super::{
    LOGIN_BASE_DELAY_MS, LOGIN_FAILURE_MEMORY_MS, LOGIN_FREE_ATTEMPTS, LOGIN_MAX_DELAY_MS, Room,
    Subscription, overlay_values, unavailable,
};
use crate::{
    context::EditorContext,
    error::{Error, Result},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, watch};
use uuid::Uuid;

const MAX_SESSIONS: usize = 10_000;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_COUNTERS: usize = 100_000;
const TTL: Duration = Duration::from_secs(10);
type Key = (Uuid, Uuid, Uuid);
type RoomKey = (Uuid, Uuid);
struct Entry {
    value: Value,
    raw: String,
    expires: Instant,
    /// Something the other participants can see changed since the last announcement.
    news: bool,
}
struct Counter {
    count: u32,
    expires: Instant,
}
struct Login {
    failures: u32,
    expires: Instant,
    blocked: Instant,
}
#[derive(Default)]
struct Data {
    sessions: HashMap<Key, Entry>,
    bytes: usize,
    counters: HashMap<String, Counter>,
    logins: HashMap<String, Login>,
    swept: Option<Instant>,
}
impl Data {
    fn sweep(&mut self, now: Instant) {
        if self
            .swept
            .is_some_and(|last| now.duration_since(last) < Duration::from_secs(1))
        {
            return;
        }
        self.sessions.retain(|_, entry| entry.expires > now);
        self.bytes = self.sessions.values().map(|entry| entry.raw.len()).sum();
        self.counters.retain(|_, entry| entry.expires > now);
        self.logins.retain(|_, entry| entry.expires > now);
        self.swept = Some(now);
    }
}
#[derive(Default)]
pub(crate) struct Memory {
    data: Mutex<Data>,
    rooms: Mutex<HashMap<RoomKey, Weak<Room>>>,
}
impl Memory {
    pub async fn store(
        &self,
        room: EditorContext,
        sequence: i64,
        presence: &Value,
        interaction: &Value,
    ) -> Result<()> {
        let now = Instant::now();
        let mut data = self.data.lock().await;
        data.sweep(now);
        let key = (room.organization, room.document, room.editor);
        let old = data.sessions.get(&key).filter(|entry| entry.expires > now);
        if old.is_some_and(|entry| {
            entry.value["sequence"]
                .as_i64()
                .is_some_and(|old| old > sequence)
        }) {
            // A stale write never extends the lifetime of the accepted presence.
            return Ok(());
        }
        let presence = serde_json::to_string(presence)?;
        let news = !interaction.is_null()
            || old.is_none_or(|old| old.news || old.value["presence"] != presence);
        let mut value = json!({"sequence": sequence, "presence": presence, "interaction": if interaction.is_null() { Value::Null } else { json!(serde_json::to_string(interaction)?) }, "interactionSequence": interaction["sequence"].as_i64().unwrap_or(0)});
        // Until its SQL commit, a write leaves the accepted presence readable.
        if let Some(old) = old {
            value["previous"] = if old.value["sequence"] == sequence {
                old.value["previous"].clone()
            } else {
                json!({"sequence": old.value["sequence"], "presence": old.value["presence"]})
            };
        }
        if interaction.is_null()
            && let Some(old) = old
        {
            value["interaction"] = old.value["interaction"].clone();
            value["interactionSequence"] = old.value["interactionSequence"].clone();
        }
        let raw = serde_json::to_string(&value)?;
        let old_len = data.sessions.get(&key).map_or(0, |entry| entry.raw.len());
        let bytes = data.bytes - old_len + raw.len();
        if raw.len() > 500_000
            || bytes > MAX_BYTES
            || !data.sessions.contains_key(&key) && data.sessions.len() >= MAX_SESSIONS
        {
            return Err(unavailable());
        }
        data.sessions.insert(
            key,
            Entry {
                value,
                raw,
                expires: now + TTL,
                news,
            },
        );
        data.bytes = bytes;
        Ok(())
    }
    /// Wakes the others after a committed presence, unless it only kept the session alive.
    /// Streams also read once a second, so a lock taken by a heartbeat is never missed.
    pub async fn notify_presence(&self, room: EditorContext) {
        let news = self
            .data
            .lock()
            .await
            .sessions
            .get_mut(&(room.organization, room.document, room.editor))
            .is_none_or(|entry| std::mem::take(&mut entry.news));
        if news {
            self.notify(room.organization, room.document).await;
        }
    }
    pub async fn overlay(&self, org: Uuid, doc: Uuid, peers: &mut [Value]) -> Result<()> {
        if peers.len() > 100 {
            return Err(unavailable());
        }
        let keys = peers
            .iter()
            .map(|peer| {
                Uuid::parse_str(peer["sessionId"].as_str().unwrap_or(""))
                    .map(|id| (org, doc, id))
                    .map_err(|_| unavailable())
            })
            .collect::<Result<Vec<_>>>()?;
        let now = Instant::now();
        let mut data = self.data.lock().await;
        data.sweep(now);
        let entries = keys
            .iter()
            .map(|key| data.sessions.get(key).filter(|entry| entry.expires > now))
            .collect::<Vec<_>>();
        if entries
            .iter()
            .flatten()
            .map(|entry| entry.raw.len())
            .sum::<usize>()
            > 1_000_000
        {
            return Err(unavailable());
        }
        let values = entries
            .into_iter()
            .map(|entry| entry.map(|entry| entry.raw.clone()))
            .collect();
        drop(data);
        overlay_values(peers, values)
    }
    pub async fn remove(&self, room: EditorContext) {
        let mut data = self.data.lock().await;
        data.sweep(Instant::now());
        if let Some(entry) = data
            .sessions
            .remove(&(room.organization, room.document, room.editor))
        {
            data.bytes -= entry.raw.len();
        }
    }
    pub async fn consume(&self, key: &str, max: u32, window: Duration) -> bool {
        let now = Instant::now();
        let mut data = self.data.lock().await;
        data.sweep(now);
        if data
            .counters
            .get(key)
            .is_some_and(|entry| entry.expires <= now)
        {
            data.counters.remove(key);
        }
        if let Some(entry) = data.counters.get_mut(key) {
            if entry.count >= max {
                return false;
            }
            entry.count += 1;
            return true;
        }
        // Never grant untracked requests or evict an active protection under saturation.
        if max == 0 || key.len() > 512 || data.counters.len() >= MAX_COUNTERS {
            return false;
        }
        data.counters.insert(
            key.to_owned(),
            Counter {
                count: 1,
                expires: now + window,
            },
        );
        true
    }
    pub async fn login_blocked(&self, subject: &str) -> bool {
        let now = Instant::now();
        let mut data = self.data.lock().await;
        data.sweep(now);
        if let Some(entry) = data.logins.get(subject).filter(|entry| entry.expires > now) {
            return entry.blocked > now;
        }
        subject.len() > 512 || data.logins.len() >= MAX_COUNTERS
    }
    pub async fn record_login_failure(&self, subject: &str) -> Result<()> {
        let now = Instant::now();
        let mut data = self.data.lock().await;
        data.sweep(now);
        if data
            .logins
            .get(subject)
            .is_some_and(|entry| entry.expires <= now)
        {
            data.logins.remove(subject);
        }
        if subject.len() > 512
            || !data.logins.contains_key(subject) && data.logins.len() >= MAX_COUNTERS
        {
            return Err(Error::new(429, "RATE_LIMITED"));
        }
        let entry = data.logins.entry(subject.to_owned()).or_insert(Login {
            failures: 0,
            expires: now,
            blocked: now,
        });
        entry.failures = entry.failures.saturating_add(1);
        entry.expires = now + Duration::from_millis(LOGIN_FAILURE_MEMORY_MS);
        if entry.failures >= LOGIN_FREE_ATTEMPTS {
            let exponent = (entry.failures - LOGIN_FREE_ATTEMPTS).min(20);
            let delay = (LOGIN_BASE_DELAY_MS * (1_u64 << exponent)).min(LOGIN_MAX_DELAY_MS);
            entry.blocked = now + Duration::from_millis(delay);
        }
        Ok(())
    }
    pub async fn clear_login_failures(&self, subject: &str) {
        let mut data = self.data.lock().await;
        data.sweep(Instant::now());
        data.logins.remove(subject);
    }
    pub async fn notify(&self, org: Uuid, doc: Uuid) {
        let mut rooms = self.rooms.lock().await;
        rooms.retain(|_, room| room.strong_count() > 0);
        if let Some(room) = rooms.get(&(org, doc)).and_then(Weak::upgrade)
            && let Some(sender) = &room.sender
        {
            sender.send_modify(|n| *n = n.wrapping_add(1));
        }
    }
    pub async fn subscribe(&self, room: EditorContext) -> Result<Subscription> {
        let mut rooms = self.rooms.lock().await;
        rooms.retain(|_, room| room.strong_count() > 0);
        let key = (room.organization, room.document);
        let room = if let Some(room) = rooms.get(&key).and_then(Weak::upgrade) {
            room
        } else {
            if rooms.len() >= 200 {
                return Err(Error::new(429, "COLLABORATION_CAPACITY"));
            }
            let (sender, receiver) = watch::channel(0_u64);
            let room = Arc::new(Room {
                sender: Some(sender),
                receiver,
            });
            rooms.insert(key, Arc::downgrade(&room));
            room
        };
        Ok(Subscription {
            receiver: room.receiver.clone(),
            _room: room,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::{LOGIN_FREE_ATTEMPTS, unavailable};
    use super::{Counter, Login, MAX_COUNTERS, Memory};
    use crate::{context::EditorContext, error::Result};
    use serde_json::{Value, json};
    use std::{
        sync::Arc,
        time::{Duration, Instant},
    };
    use uuid::Uuid;
    fn room() -> EditorContext {
        EditorContext {
            organization: Uuid::new_v4(),
            document: Uuid::new_v4(),
            editor: Uuid::new_v4(),
        }
    }
    fn peer(room: EditorContext, sequence: i64, interaction: i64) -> Vec<Value> {
        vec![
            json!({"sessionId":room.editor,"sequence":sequence,"interactionSequence":interaction,"interactionActive":true}),
        ]
    }
    #[tokio::test]
    async fn memory_preserves_sequences_previews_and_sql_visibility() -> Result<()> {
        let store = Memory::default();
        let room = room();
        let presence = json!({"cursor":{"x":2,"y":3}});
        let interaction = json!({"sequence":1,"preview":"moving"});
        store.store(room, 1, &presence, &interaction).await?;
        store.store(room, 2, &presence, &Value::Null).await?;
        store
            .store(room, 1, &json!({"cursor":{"x":999}}), &Value::Null)
            .await?;
        let mut peers = peer(room, 2, 1);
        store
            .overlay(room.organization, room.document, &mut peers)
            .await?;
        assert_eq!(peers[0]["presence"], presence);
        assert_eq!(peers[0]["interaction"], interaction);
        // A newer temporary write before a failed SQL commit cannot become visible.
        store
            .store(room, 3, &json!({"cursor":{"x":999}}), &Value::Null)
            .await?;
        let mut peers = peer(room, 2, 1);
        store
            .overlay(room.organization, room.document, &mut peers)
            .await?;
        assert_eq!(peers[0]["presence"], presence);
        let mut peers = peer(room, 4, 1);
        store
            .overlay(room.organization, room.document, &mut peers)
            .await?;
        assert!(peers[0]["presence"]["cursor"].is_null());
        store.store(room, 3, &presence, &Value::Null).await?;
        let mut foreign = peer(room, 3, 1);
        store
            .overlay(Uuid::new_v4(), room.document, &mut foreign)
            .await?;
        assert!(foreign[0]["presence"]["cursor"].is_null());
        store
            .data
            .lock()
            .await
            .sessions
            .get_mut(&(room.organization, room.document, room.editor))
            .ok_or_else(unavailable)?
            .expires = Instant::now();
        let mut expired = peer(room, 3, 1);
        store
            .overlay(room.organization, room.document, &mut expired)
            .await?;
        assert!(expired[0]["presence"]["cursor"].is_null());
        store.remove(room).await;
        assert_eq!(store.data.lock().await.bytes, 0);
        Ok(())
    }
    #[tokio::test]
    async fn memory_notifications_share_only_the_authorized_room() -> Result<()> {
        let store = Memory::default();
        let room = room();
        let mut one = store.subscribe(room).await?;
        let mut two = store
            .subscribe(EditorContext {
                editor: Uuid::new_v4(),
                ..room
            })
            .await?;
        assert!(Arc::ptr_eq(&one._room, &two._room));
        store.notify(Uuid::new_v4(), room.document).await;
        assert!(!one.receiver.has_changed().map_err(|_| unavailable())?);
        store.notify(room.organization, room.document).await;
        tokio::time::timeout(Duration::from_millis(100), one.changed())
            .await
            .map_err(|_| unavailable())?;
        tokio::time::timeout(Duration::from_millis(100), two.changed())
            .await
            .map_err(|_| unavailable())?;
        drop(one);
        drop(two);
        store.notify(room.organization, room.document).await;
        assert!(store.rooms.lock().await.is_empty());
        Ok(())
    }
    #[tokio::test]
    async fn memory_announces_what_changed_and_keeps_quiet_heartbeats() -> Result<()> {
        let store = Memory::default();
        let room = room();
        let mut peer = store.subscribe(room).await?;
        let mut announced = async |sequence, cursor, interaction: Value| -> Result<bool> {
            store
                .store(
                    room,
                    sequence,
                    &json!({"cursor":{"x":cursor}}),
                    &interaction,
                )
                .await?;
            store.notify_presence(room).await;
            let changed = peer.receiver.has_changed().map_err(|_| unavailable())?;
            peer.receiver.mark_unchanged();
            Ok(changed)
        };
        assert!(announced(1, 2, Value::Null).await?);
        assert!(!announced(2, 2, Value::Null).await?);
        assert!(announced(3, 5, Value::Null).await?);
        assert!(announced(4, 5, json!({"sequence":1})).await?);
        assert!(!announced(5, 5, Value::Null).await?);
        // A change whose commit failed is announced with the next accepted write.
        store
            .store(room, 6, &json!({"cursor":{"x":9}}), &Value::Null)
            .await?;
        assert!(announced(7, 9, Value::Null).await?);
        Ok(())
    }
    #[tokio::test]
    async fn memory_bounds_frames_and_releases_removed_payloads() -> Result<()> {
        let store = Memory::default();
        let room = room();
        let mut peers = Vec::new();
        for _ in 0..3 {
            let room = EditorContext {
                editor: Uuid::new_v4(),
                ..room
            };
            store
                .store(
                    room,
                    1,
                    &json!({"fixture":"x".repeat(350_000)}),
                    &Value::Null,
                )
                .await?;
            peers.extend(peer(room, 1, 0));
        }
        assert!(
            store
                .overlay(room.organization, room.document, &mut peers)
                .await
                .is_err()
        );
        assert!(
            store
                .store(
                    room,
                    1,
                    &json!({"fixture":"x".repeat(500_000)}),
                    &Value::Null
                )
                .await
                .is_err()
        );
        let mut data = store.data.lock().await;
        for entry in data.sessions.values_mut() {
            entry.expires = Instant::now();
        }
        data.swept = None;
        drop(data);
        store.store(room, 1, &json!({}), &Value::Null).await?;
        assert_eq!(store.data.lock().await.sessions.len(), 1);
        Ok(())
    }
    #[tokio::test]
    async fn memory_protections_expire_clear_and_fail_closed_at_capacity() -> Result<()> {
        let store = Arc::new(Memory::default());
        let mut tasks = Vec::new();
        for _ in 0..20 {
            let store = store.clone();
            tasks.push(tokio::spawn(async move {
                store.consume("same", 3, Duration::from_secs(60)).await
            }));
        }
        let mut admitted = 0;
        for task in tasks {
            if task.await.map_err(|_| unavailable())? {
                admitted += 1;
            }
        }
        assert_eq!(admitted, 3);
        for _ in 0..LOGIN_FREE_ATTEMPTS - 1 {
            store.record_login_failure("one").await?;
        }
        assert!(!store.login_blocked("one").await);
        store.record_login_failure("one").await?;
        assert!(store.login_blocked("one").await);
        assert!(!store.login_blocked("other").await);
        store.clear_login_failures("one").await;
        assert!(!store.login_blocked("one").await);
        let now = Instant::now();
        let mut data = store.data.lock().await;
        data.counters
            .get_mut("same")
            .ok_or_else(unavailable)?
            .expires = now;
        drop(data);
        assert!(store.consume("same", 3, Duration::from_secs(60)).await);
        let mut data = store.data.lock().await;
        for i in 0..MAX_COUNTERS {
            data.counters.insert(
                format!("flood:{i}"),
                Counter {
                    count: 1,
                    expires: now + Duration::from_secs(60),
                },
            );
            data.logins.insert(
                format!("flood:{i}"),
                Login {
                    failures: 1,
                    expires: now + Duration::from_secs(60),
                    blocked: now,
                },
            );
        }
        drop(data);
        assert!(!store.consume("new", 1, Duration::from_secs(60)).await);
        assert!(store.login_blocked("new").await);
        assert!(store.record_login_failure("new").await.is_err());
        assert!(store.data.lock().await.counters.contains_key("flood:0"));
        Ok(())
    }
}
