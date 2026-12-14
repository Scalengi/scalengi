//! Temporary collaboration state: presence, the latest interaction and the protection
//! counters of one Core process. It never owns authorization or durable commits, which stay
//! in PostgreSQL (ADR 0031).
mod memory;
use crate::{context::EditorContext, error::Result};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::sync::watch;
use uuid::Uuid;
const LOGIN_FAILURE_MEMORY_MS: u64 = 60 * 60 * 1000;
const LOGIN_FREE_ATTEMPTS: u32 = 5;
const LOGIN_BASE_DELAY_MS: u64 = 2_000;
const LOGIN_MAX_DELAY_MS: u64 = 15 * 60 * 1000;
fn unavailable() -> crate::error::Error {
    crate::error::Error::new(503, "COLLABORATION_UNAVAILABLE")
}
struct Room {
    sender: Option<watch::Sender<u64>>,
    receiver: watch::Receiver<u64>,
}
pub(crate) struct Subscription {
    _room: Arc<Room>,
    receiver: watch::Receiver<u64>,
}
impl Subscription {
    pub async fn changed(&mut self) {
        let _ = self.receiver.changed().await;
    }
}
/// Shared by every request of the process; cloning shares the same state.
#[derive(Clone, Default)]
pub(crate) struct Temporary(Arc<memory::Memory>);
impl Temporary {
    pub fn memory() -> Self {
        Self::default()
    }
    pub async fn store(
        &self,
        room: EditorContext,
        sequence: i64,
        presence: &Value,
        interaction: &Value,
    ) -> Result<()> {
        self.0.store(room, sequence, presence, interaction).await
    }
    pub async fn overlay(&self, org: Uuid, doc: Uuid, peers: &mut [Value]) -> Result<()> {
        self.0.overlay(org, doc, peers).await
    }
    pub async fn remove(&self, room: EditorContext) -> Result<()> {
        self.0.remove(room).await;
        Ok(())
    }
    pub async fn consume(&self, key: &str, max: u32, window: Duration) -> Result<bool> {
        Ok(self.0.consume(key, max, window).await)
    }
    pub async fn login_blocked(&self, subject: &str) -> Result<bool> {
        Ok(self.0.login_blocked(subject).await)
    }
    pub async fn record_login_failure(&self, subject: &str) -> Result<()> {
        self.0.record_login_failure(subject).await
    }
    pub async fn clear_login_failures(&self, subject: &str) -> Result<()> {
        self.0.clear_login_failures(subject).await;
        Ok(())
    }
    pub async fn notify(&self, org: Uuid, doc: Uuid) -> Result<()> {
        self.0.notify(org, doc).await;
        Ok(())
    }
    pub async fn notify_presence(&self, room: EditorContext) -> Result<()> {
        self.0.notify_presence(room).await;
        Ok(())
    }
    pub async fn subscribe(&self, room: EditorContext) -> Result<Subscription> {
        self.0.subscribe(room).await
    }
}
fn overlay_values(peers: &mut [Value], values: Vec<Option<String>>) -> Result<()> {
    for (peer, raw) in peers.iter_mut().zip(values) {
        let seq = peer["sequence"].clone();
        let i_seq = peer["interactionSequence"].clone();
        let active = peer["interactionActive"].as_bool().unwrap_or(false);
        let object = peer.as_object_mut().ok_or_else(unavailable)?;
        for key in ["sequence", "interactionSequence", "interactionActive"] {
            object.remove(key);
        }
        peer["presence"] = json!({"selectedElementIds":[]});
        peer["interaction"] = Value::Null;
        if let Some(raw) = raw {
            if raw.len() > 500_000 {
                return Err(unavailable());
            }
            let value: Value = serde_json::from_str(&raw).map_err(|_| unavailable())?;
            // Temporary writes precede the SQL commit: a rolled-back or newer version is
            // invisible, and the last accepted one stays shown meanwhile.
            let accepted = if value["sequence"] == seq {
                Some(&value["presence"])
            } else if value["previous"]["sequence"] == seq {
                Some(&value["previous"]["presence"])
            } else {
                None
            };
            if let Some(presence) = accepted {
                peer["presence"] = serde_json::from_str(presence.as_str().ok_or_else(unavailable)?)
                    .map_err(|_| unavailable())?;
                if active && value["interactionSequence"] == i_seq {
                    peer["interaction"] = if let Some(raw) = value["interaction"].as_str() {
                        serde_json::from_str(raw).map_err(|_| unavailable())?
                    } else {
                        Value::Null
                    };
                }
            }
        }
    }
    Ok(())
}
