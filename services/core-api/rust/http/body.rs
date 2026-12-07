//! The memory a request body may cost. A JSON tree takes many times the
//! size of its text, so a large body is read only after the caller was admitted, a few at a
//! time, and the cost of its values is bounded before it is decoded.
use crate::error::{Error, Result};
use serde_json::Value;
use std::time::Duration;
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;

/// Bodies up to this size are cheap enough to decode without the steps below.
pub(super) const SMALL: usize = 65_536;
/// Large bodies decoded at the same time in one process.
const LARGE_AT_ONCE: usize = 2;
/// How long a large body waits for its turn before the request is refused as busy.
const WAIT: Duration = Duration::from_secs(5);
/// Cost of the values a large body may hold. A string, number or literal costs 1.
/// Measured on a 512 MB Core: a decoded object or array that holds anything takes about
/// a kilobyte with its copies, against a few dozen bytes for a scalar, hence its weight.
/// At this bound the worst shapes stay near 60 MB per body.
pub(super) const MAX_COST: usize = 1_000_000;
/// Cost of an object or an array.
const CONTAINER: usize = 16;

static LARGE: Semaphore = Semaphore::const_new(LARGE_AT_ONCE);

/// Memory, in KiB, of the large bodies being received or waiting for
/// their turn in the whole process. Admitted bodies used to arrive all at once, each up
/// to 25 MB, and only then queue for one of the turns above.
const IN_FLIGHT_KIB: usize = 64 * 1024;
/// Large bodies one account may have in flight at the same time.
const PER_ACCOUNT: usize = 2;

static IN_FLIGHT: Semaphore = Semaphore::const_new(IN_FLIGHT_KIB);
static ACCOUNTS: super::share::Shares = super::share::Shares::new(PER_ACCOUNT);

/// The room a large body takes while its request lives.
pub(super) struct Reservation {
    _memory: SemaphorePermit<'static>,
    _account: super::share::Share,
}

/// Reserves the room of a large body before its first byte is read: `bytes` is its declared
/// length, or the limit of its route when it declares none. A body that finds no room
/// within `WAIT`, or whose account already has its share in flight, is refused as busy.
pub(super) async fn reserve(account: Uuid, bytes: usize) -> Result<Reservation> {
    let busy = || Error::new(503, "BUSY");
    let slot = ACCOUNTS.take(account).ok_or_else(busy)?;
    let kib = u32::try_from(bytes.div_ceil(1024).clamp(1, IN_FLIGHT_KIB)).map_err(|_| busy())?;
    match tokio::time::timeout(WAIT, IN_FLIGHT.acquire_many(kib)).await {
        Ok(Ok(memory)) => Ok(Reservation {
            _memory: memory,
            _account: slot,
        }),
        _ => Err(busy()),
    }
}

/// Time a large body may take to arrive (25 MB at about 1 MB/s).
const RECEIVE: Duration = Duration::from_secs(30);

/// Reads a body up to `limit` bytes; a large one must arrive within `RECEIVE`.
pub(super) async fn receive(
    body: axum::body::Body,
    limit: usize,
    large: bool,
) -> Result<axum::body::Bytes> {
    let read = axum::body::to_bytes(body, limit);
    let bytes = if large {
        tokio::time::timeout(RECEIVE, read)
            .await
            .map_err(|_| Error::new(408, "INVALID_REQUEST"))?
    } else {
        read.await
    };
    bytes.map_err(|_| Error::new(413, "INVALID_REQUEST"))
}

/// Turn of a large body, taken once it was received; held until its request is answered.
pub(super) async fn large_turn() -> Result<SemaphorePermit<'static>> {
    match tokio::time::timeout(WAIT, LARGE.acquire()).await {
        Ok(Ok(permit)) => Ok(permit),
        _ => Err(Error::new(503, "BUSY")),
    }
}

/// Adds up the cost of the JSON values of `bytes` without decoding them, and refuses past
/// `max`. The sum is an upper bound for valid JSON: every value starts with `{`, `[`, `"`, a
/// digit, `-` or a literal letter outside a string, and a key is counted like a string.
pub(super) fn bounded(bytes: &[u8], max: usize) -> Result<()> {
    let mut cost = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    let mut in_scalar = false;
    for &b in bytes {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        let value = match b {
            b'"' => {
                in_string = true;
                in_scalar = false;
                1
            }
            b'{' | b'[' => {
                in_scalar = false;
                CONTAINER
            }
            b'-' | b'0'..=b'9' | b't' | b'f' | b'n' => {
                let first = !in_scalar;
                in_scalar = true;
                usize::from(first)
            }
            _ => {
                if b != b'.' && b != b'+' && !b.is_ascii_alphanumeric() {
                    in_scalar = false;
                }
                0
            }
        };
        if value > 0 {
            cost += value;
            if cost > max {
                return Err(Error::new(413, "INVALID_REQUEST"));
            }
        }
    }
    Ok(())
}

/// Decodes and canonicalizes a body, keeping as few copies alive at once as possible:
/// the text goes before the canonical copy is made, the first tree before the second.
pub(super) fn decode(bytes: axum::body::Bytes) -> Result<Value> {
    let first: Value = serde_json::from_slice(&bytes)?;
    drop(bytes);
    // PostgreSQL stores no NUL character; refused here as a bad request
    // instead of failing in whichever statement meets it first.
    if holds_nul(&first) {
        return Err(Error::invalid());
    }
    let canonical = serde_json_canonicalizer::to_vec(&first)?;
    drop(first);
    Ok(serde_json::from_slice(&canonical)?)
}

/// Whether a key or a text of `value` holds a NUL character.
fn holds_nul(value: &Value) -> bool {
    match value {
        Value::String(text) => text.contains('\0'),
        Value::Array(items) => items.iter().any(holds_nul),
        Value::Object(fields) => fields
            .iter()
            .any(|(key, item)| key.contains('\0') || holds_nul(item)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{bounded, decode};
    use serde_json::json;

    #[test]
    fn counts_values_without_decoding_and_ignores_strings() {
        // Object (16), two keys, two values.
        assert!(bounded(br#"{"a":1,"b":"x"}"#, 20).is_ok());
        assert!(bounded(br#"{"a":1,"b":"x"}"#, 19).is_err());
        // Braces, commas and escaped quotes inside a string are one value.
        assert!(bounded(br#"["{[,],}\"{{{", -12.5e+3, true, null]"#, 20).is_ok());
        assert!(bounded(br#"["{[,],}\"{{{", -12.5e+3, true, null]"#, 19).is_err());
        let many = format!("[{}0]", "0,".repeat(1000));
        assert!(bounded(many.as_bytes(), 1016).is_err());
        assert!(bounded(many.as_bytes(), 1017).is_ok());
    }

    #[test]
    fn small_objects_of_a_large_body_are_refused() {
        let item = r#"{"a":0},"#;
        let body = format!("{{\"rows\":[{}{{}}]}}", item.repeat(60_000));
        assert!(bounded(body.as_bytes(), super::MAX_COST).is_err());
        let nested = format!("[{}0]", "[[[[]]]],".repeat(16_000));
        assert!(bounded(nested.as_bytes(), super::MAX_COST).is_err());
        // Scalars are cheap: a million of them would pass.
        let flat = format!("[{}0]", "0,".repeat(900_000));
        assert!(bounded(flat.as_bytes(), super::MAX_COST).is_ok());
    }

    #[test]
    fn a_nul_character_is_a_bad_request() {
        let decode = |text: &'static [u8]| decode(axum::body::Bytes::from_static(text));
        assert!(decode(br#"{"a":"x\u0000"}"#).is_err());
        assert!(decode(br#"{"a\u0000":1}"#).is_err());
        assert!(decode(br#"{"a":[{"b":"\u0000"}]}"#).is_err());
        // The six characters of the escape, written as text, are not a NUL.
        assert!(decode(br#"{"a":"\\u0000"}"#).is_ok());
    }

    #[tokio::test]
    async fn large_bodies_reserve_their_room_before_they_are_read() {
        // Two imports of one account hold their room; its third large
        // body is refused at once, and another account's import finds no room left.
        let account = uuid::Uuid::new_v4();
        let first = super::reserve(account, 25_000_000).await;
        let second = super::reserve(account, 25_000_000).await;
        assert!(first.is_ok() && second.is_ok());
        let started = std::time::Instant::now();
        assert!(super::reserve(account, 70_000).await.is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        let other = uuid::Uuid::new_v4();
        // A record of a few megabytes still fits beside them.
        assert!(super::reserve(other, 5_000_000).await.is_ok());
        assert!(super::reserve(other, 25_000_000).await.is_err());
        drop(first);
        assert!(super::reserve(other, 25_000_000).await.is_ok());
        assert!(super::reserve(account, 70_000).await.is_ok());
    }

    #[test]
    fn decoding_canonicalizes_like_the_protocol() -> crate::error::Result<()> {
        let value = decode(axum::body::Bytes::from_static(
            br#"{"b":1.0,"a":[true,"x"]}"#,
        ))?;
        assert_eq!(
            value,
            crate::protocol::normalize(&json!({"b":1.0,"a":[true,"x"]}))?
        );
        Ok(())
    }
}
