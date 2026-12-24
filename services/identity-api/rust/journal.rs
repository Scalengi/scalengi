//! Security journal of the instance: what happened to accounts and sign-in, for instance
//! administrators (ADR 0046). An event that describes a change is written in the
//! transaction of that change, so that neither exists without the other. An event that
//! describes a sign-in or a sign-out is written on its own: a journal failure is logged and
//! never locks people out. No password, token, cookie or client secret ever gets here.
use std::sync::Mutex;

use serde_json::{Map, Value};
use time::OffsetDateTime;

use crate::{
    models::UserRecord,
    observability::Origin,
    postgres::{self, PgConnection, PgPool},
};

/// Longest text kept in a detail; a longer one is cut.
const MAX_DETAIL: usize = 500;
/// Refused sign-ins stored per minute, all clients together: past it, one event says that
/// the rest was left out. An anonymous flood must not fill the database.
const MAX_FAILURES_PER_MINUTE: u32 = 600;

#[derive(Clone, Debug, Default)]
struct Account {
    id: Option<String>,
    email: Option<String>,
    name: Option<String>,
}

impl From<&UserRecord> for Account {
    fn from(user: &UserRecord) -> Self {
        Self {
            id: Some(user.id.clone()),
            email: Some(user.email.clone()),
            name: Some(user.display_name.chars().take(200).collect()),
        }
    }
}

/// One event, built then written once.
#[derive(Debug)]
#[must_use = "an event is nothing until it is written or recorded"]
pub struct Event {
    action: &'static str,
    reason: Option<&'static str>,
    failed: bool,
    actor: Account,
    subject: Account,
    details: Map<String, Value>,
}

impl Event {
    pub fn new(action: &'static str) -> Self {
        Self {
            action,
            reason: None,
            failed: false,
            actor: Account::default(),
            subject: Account::default(),
            details: Map::new(),
        }
    }

    /// A refusal, with a stable code that says why.
    pub fn refused(action: &'static str, reason: &'static str) -> Self {
        Self {
            reason: Some(reason),
            failed: true,
            ..Self::new(action)
        }
    }

    /// Something a person did to their own account.
    pub fn own(action: &'static str, user: &UserRecord) -> Self {
        Self::new(action).by(user).about(user)
    }

    pub fn by(mut self, actor: &UserRecord) -> Self {
        self.actor = actor.into();
        self
    }

    pub fn about(mut self, subject: &UserRecord) -> Self {
        self.subject = subject.into();
        self
    }

    /// The address given by someone who is not signed in.
    pub fn about_address(mut self, email: &str) -> Self {
        self.subject.email = Some(email.chars().take(254).collect());
        self
    }

    pub fn detail(mut self, key: &str, value: impl Into<Value>) -> Self {
        let value = match value.into() {
            Value::String(text) if text.chars().count() > MAX_DETAIL => {
                Value::String(text.chars().take(MAX_DETAIL).collect())
            }
            // Short named values only: a list is worded, an object is refused.
            Value::Array(items) => Value::String(
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", ")
                    .chars()
                    .take(MAX_DETAIL)
                    .collect(),
            ),
            Value::Object(_) => Value::Null,
            value => value,
        };
        self.details.insert(key.to_owned(), value);
        self
    }

    /// `keyBefore` and `keyAfter`, only when the value changed.
    pub fn change(self, key: &str, before: impl Into<Value>, after: impl Into<Value>) -> Self {
        let (before, after) = (before.into(), after.into());
        if before == after {
            return self;
        }
        self.detail(&format!("{key}Before"), before)
            .detail(&format!("{key}After"), after)
    }

    pub fn is_empty(&self) -> bool {
        self.details.is_empty()
    }

    /// Writes the event in the caller's transaction, whose failure cancels both.
    pub async fn write(self, connection: &mut PgConnection) -> Result<(), postgres::Error> {
        let origin = Origin::current();
        let outcome = if self.failed { "failure" } else { "success" };
        let id: i64 = postgres::query_scalar(
            "INSERT INTO security_events(action, outcome, reason, actor_id, actor_email, \
             actor_name, subject_id, subject_email, subject_name, request_id, \
             client_address, user_agent, details) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::text::jsonb) RETURNING id",
        )
        .bind(self.action)
        .bind(outcome)
        .bind(self.reason)
        .bind(&self.actor.id)
        .bind(&self.actor.email)
        .bind(&self.actor.name)
        .bind(&self.subject.id)
        .bind(&self.subject.email)
        .bind(&self.subject.name)
        .bind(Some(&origin.request_id).filter(|id| !id.is_empty()))
        .bind(&origin.client_address)
        .bind(&origin.user_agent)
        .bind(Value::Object(self.details).to_string())
        .fetch_one(connection)
        .await?;
        // The container log keeps the same event without any address or name. Its fields are
        // a documented format (docs/operations/migrations-and-logs.md): only add to them.
        tracing::info!(
            target: "scalengi_security",
            event = "identity.security",
            format = 1,
            event_id = id,
            action = self.action,
            outcome,
            reason = self.reason,
            actor_id = self.actor.id,
            subject_id = self.subject.id,
            request_id = origin.request_id
        );
        Ok(())
    }

    /// Writes an event that changes nothing by itself: a failure is logged, not raised.
    pub async fn record(self, pool: &PgPool) {
        let action = self.action;
        let written = async {
            let mut connection = pool.acquire().await?;
            self.write(&mut connection).await
        }
        .await;
        if written.is_err() {
            tracing::error!(
                event = "identity.journal.failed",
                action,
                "security event not recorded"
            );
        }
    }
}

struct Window {
    since: i64,
    count: u32,
}
static FAILURES: Mutex<Window> = Mutex::new(Window { since: 0, count: 0 });

#[derive(Debug, PartialEq, Eq)]
enum Admission {
    Keep,
    /// The first one left out in this minute.
    Announce,
    Drop,
}

impl Window {
    fn admit(&mut self, now: i64) -> Admission {
        if now - self.since >= 60 {
            *self = Self {
                since: now,
                count: 0,
            };
        }
        self.count = self.count.saturating_add(1);
        match self.count {
            count if count <= MAX_FAILURES_PER_MINUTE => Admission::Keep,
            count if count == MAX_FAILURES_PER_MINUTE + 1 => Admission::Announce,
            _ => Admission::Drop,
        }
    }
}

/// A refused sign-in by someone who is not signed in, within the envelope above.
pub async fn refused_sign_in(event: Event, pool: &PgPool) {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let admission = match FAILURES.lock() {
        Ok(mut window) => window.admit(now),
        Err(_) => Admission::Keep,
    };
    match admission {
        Admission::Keep => event.record(pool).await,
        Admission::Announce => {
            Event::refused("signin.flood", "too_many_failures")
                .detail("limit", MAX_FAILURES_PER_MINUTE)
                .record(pool)
                .await
        }
        Admission::Drop => {}
    }
}

/// Applies the retention; only the database function may remove events.
pub async fn purge(pool: &PgPool) -> Result<i64, postgres::Error> {
    postgres::query_scalar("SELECT purge_security_events()")
        .fetch_one(pool)
        .await
}

/// Seals the committed events that wait (ADR 0053); returns how many.
pub async fn seal(pool: &PgPool) -> Result<i64, postgres::Error> {
    postgres::query_scalar("SELECT seal_security_events()")
        .fetch_one(pool)
        .await
}

/// Seals new events every ten seconds, and writes the head of the chain to the output when it
/// moved, at start then every hour: a copy kept by a central log tool is what a server
/// administrator cannot rewrite.
pub async fn watch_chain(pool: PgPool) {
    const HEAD_EVERY: std::time::Duration = std::time::Duration::from_secs(60 * 60);
    let mut written = 0;
    let mut due = tokio::time::Instant::now();
    loop {
        match seal(&pool).await {
            // More events than one round takes: go on at once.
            Ok(2000..) => continue,
            Ok(_) if tokio::time::Instant::now() >= due => {
                if let Ok((seal, hash)) = postgres::query_as::<_, (i64, String)>(
                    "SELECT seq, encode(hash, 'hex') FROM security_chain",
                )
                .fetch_one(&pool)
                .await
                {
                    if seal > written {
                        tracing::info!(
                            target: "scalengi_security",
                            event = "security.chain",
                            format = 1,
                            seal,
                            hash
                        );
                    }
                    written = seal;
                    due += HEAD_EVERY;
                }
            }
            Ok(_) => {}
            Err(_) => tracing::warn!("security events not sealed; next try in ten seconds"),
        }
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
    }
}

/// At start, then every hour.
pub async fn watch_retention(pool: PgPool) {
    loop {
        if purge(&pool).await.is_err() {
            tracing::warn!("security journal retention not applied; next try in an hour");
        }
        tokio::time::sleep(std::time::Duration::from_secs(60 * 60)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn details_are_short_values_and_unchanged_fields_are_left_out() {
        let event = Event::new("account.updated")
            .change("role", "member", "admin")
            .change("active", true, true)
            .detail("long", "x".repeat(900))
            .detail("domains", json!(["a.example", "b.example"]))
            .detail("object", json!({"secret": "no"}));
        assert_eq!(event.details["roleBefore"], "member");
        assert_eq!(event.details["roleAfter"], "admin");
        assert!(!event.details.contains_key("activeBefore"));
        assert_eq!(event.details["long"].as_str().map(str::len), Some(500));
        assert_eq!(event.details["domains"], "a.example, b.example");
        assert_eq!(event.details["object"], Value::Null);
    }

    #[test]
    fn a_flood_of_refusals_is_announced_once_a_minute() {
        let mut window = Window { since: 0, count: 0 };
        for _ in 0..MAX_FAILURES_PER_MINUTE {
            assert_eq!(window.admit(1_000), Admission::Keep);
        }
        assert_eq!(window.admit(1_001), Admission::Announce);
        assert_eq!(window.admit(1_059), Admission::Drop);
        assert_eq!(window.admit(1_060), Admission::Keep);
    }
}
