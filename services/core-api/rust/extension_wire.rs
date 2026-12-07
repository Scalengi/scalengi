//! Versioned protocol between the Core gateway and an extension service (ADR 0031).
//!
//! The signed context identifies the caller and binds one request: it never
//! authorizes. The service re-checks membership and rights in its own transaction.
use crate::error::{Error, Result};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use std::{collections::HashMap, sync::Mutex};
use uuid::Uuid;

/// Bumped on any incompatible change; the Core refuses another value at discovery.
pub(crate) const CONTRACT: u32 = 1;
pub(crate) const HEADER: &str = "x-scalengi-context";
/// Seconds a context stays acceptable after it was signed.
pub(crate) const LIFETIME: u64 = 30;
pub(crate) const MINIMUM_SECRET: usize = 32;
pub(crate) const REJECTED: &str = "EXTENSION_CONTEXT_REJECTED";
pub(crate) const UNAVAILABLE: &str = "EXTENSION_UNAVAILABLE";
const MAXIMUM_HEADER: usize = 4096;
const MAXIMUM_NONCES: usize = 200_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Purpose {
    Manifest,
    Call,
    Machine,
    /// An extension point of a Core use case, or the delivery of a durable event.
    Hook,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Context {
    pub contract: u32,
    pub extension: String,
    pub purpose: Purpose,
    pub request_id: String,
    pub nonce: Uuid,
    /// Unix seconds.
    pub expires: u64,
    pub user: Option<Uuid>,
    pub organization: Option<Uuid>,
    /// Lowercase SHA-256 of the exact request body.
    pub body: String,
}

/// Human call forwarded after session, CSRF, budget and module checks.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CallBody {
    pub operation: String,
    pub id: Option<Uuid>,
    pub child: Option<Uuid>,
    pub element: Option<String>,
    pub input: Value,
    pub query: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HookBody {
    pub hook: String,
    pub input: Value,
}

/// Carries a producer credential: never derive `Debug`, never log.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MachineBody {
    pub operation: String,
    pub secret: String,
    pub input: Value,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RouteBudget {
    pub path: String,
    pub method: String,
    pub key: String,
    pub maximum: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Discovery {
    pub contract: u32,
    pub manifest: Value,
    pub budgets: Vec<RouteBudget>,
}

pub(crate) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    bytes
        .iter()
        .flat_map(|byte| {
            [
                HEX[(byte >> 4) as usize] as char,
                HEX[(byte & 15) as usize] as char,
            ]
        })
        .collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let digit = |byte: u8| match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    };
    bytes
        .chunks(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?))
        .collect()
}

fn mac(secret: &str, payload: &[u8]) -> Result<Hmac<Sha256>> {
    if secret.len() < MINIMUM_SECRET {
        return Err(Error::internal());
    }
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| Error::internal())?;
    mac.update(payload);
    Ok(mac)
}

/// `hex(payload).hex(HMAC-SHA256(secret, payload))`
pub(crate) fn sign(secret: &str, context: &Context) -> Result<String> {
    let payload = serde_json::to_vec(context)?;
    let signature = mac(secret, &payload)?.finalize().into_bytes();
    Ok(format!("{}.{}", hex(&payload), hex(&signature)))
}

pub(crate) struct Expected<'a> {
    pub extension: &'a str,
    pub purpose: Purpose,
    pub body: &'a [u8],
    pub now: u64,
}

/// Every failure is the same refusal: a caller learns nothing about which check failed.
pub(crate) fn verify(secret: &str, header: &str, expected: Expected<'_>) -> Result<Context> {
    let rejected = || Error::new(401, REJECTED);
    if header.len() > MAXIMUM_HEADER {
        return Err(rejected());
    }
    let (payload, signature) = header.split_once('.').ok_or_else(rejected)?;
    let payload = unhex(payload).ok_or_else(rejected)?;
    let signature = unhex(signature).ok_or_else(rejected)?;
    // Constant-time comparison, before the payload is even parsed.
    mac(secret, &payload)?
        .verify_slice(&signature)
        .map_err(|_| rejected())?;
    let context: Context = serde_json::from_slice(&payload).map_err(|_| rejected())?;
    if context.contract != CONTRACT
        || context.extension != expected.extension
        || context.purpose != expected.purpose
        || context.expires < expected.now
        || context.expires > expected.now + LIFETIME + 5
        || context.body != crate::infrastructure::digest::sha256(expected.body)
    {
        return Err(rejected());
    }
    Ok(context)
}

/// Refuses a context already seen by this process until it expires.
#[derive(Default)]
pub(crate) struct Nonces(Mutex<HashMap<Uuid, u64>>);

impl Nonces {
    pub fn admit(&self, context: &Context, now: u64) -> Result<()> {
        let mut seen = self.0.lock().map_err(|_| Error::internal())?;
        if seen.len() >= 1024 {
            seen.retain(|_, expires| *expires >= now);
        }
        if seen.len() >= MAXIMUM_NONCES {
            return Err(Error::new(503, UNAVAILABLE));
        }
        if seen.insert(context.nonce, context.expires).is_some() {
            return Err(Error::new(401, REJECTED));
        }
        Ok(())
    }
}

/// Segment match of a declared pattern such as `/api/v1/variables/{id}/history`.
pub(crate) fn matches(pattern: &str, path: &str) -> bool {
    let mut pattern = pattern.split('/');
    let mut path = path.split('/');
    loop {
        match (pattern.next(), path.next()) {
            (None, None) => return true,
            (Some(expected), Some(actual)) => {
                let placeholder = expected.starts_with('{') && expected.ends_with('}');
                if (placeholder && actual.is_empty()) || (!placeholder && expected != actual) {
                    return false;
                }
            }
            _ => return false,
        }
    }
}

/// Content type of a file an extension may serve to browsers, or `None` when the path is
/// not a plain relative name of an allowed kind. Never a directory escape, never HTML.
pub(crate) fn asset(path: &str) -> Option<&'static str> {
    let segments: Vec<&str> = path.split('/').collect();
    let plain = |segment: &&str| {
        !segment.is_empty()
            && !segment.starts_with('.')
            && segment
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
    };
    if path.len() > 200 || segments.len() > 4 || !segments.iter().all(plain) {
        return None;
    }
    match path.rsplit_once('.')?.1 {
        "js" | "mjs" => Some("text/javascript; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "map" | "json" => Some("application/json"),
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "woff2" => Some("font/woff2"),
        _ => None,
    }
}

/// Error codes are static in the Core. An extension's codes are interned once, bounded.
pub(crate) fn code(text: &str) -> &'static str {
    static CODES: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());
    let valid = (1..=64).contains(&text.len())
        && text
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_');
    let Ok(mut codes) = CODES.lock() else {
        return UNAVAILABLE;
    };
    if !valid {
        return UNAVAILABLE;
    }
    if let Some(known) = codes.iter().find(|known| **known == text) {
        return known;
    }
    if codes.len() >= 512 {
        return "EXTENSION_ERROR";
    }
    let interned: &'static str = Box::leak(text.to_owned().into_boxed_str());
    codes.push(interned);
    interned
}

#[cfg(test)]
mod tests {
    use super::{
        CONTRACT, Context, Error, Expected, LIFETIME, Nonces, Purpose, REJECTED, UNAVAILABLE, Uuid,
        asset, code, hex, mac, matches, sign, unhex, verify,
    };
    use hmac::Mac;

    type Outcome = std::result::Result<(), String>;
    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn failed(error: Error) -> String {
        error.code.to_owned()
    }

    fn context(now: u64, body: &[u8]) -> Context {
        Context {
            contract: CONTRACT,
            extension: "telemetry".into(),
            purpose: Purpose::Call,
            request_id: "request".into(),
            nonce: Uuid::new_v4(),
            expires: now + LIFETIME,
            user: Some(Uuid::new_v4()),
            organization: Some(Uuid::new_v4()),
            body: crate::infrastructure::digest::sha256(body),
        }
    }

    fn expected(now: u64, body: &[u8]) -> Expected<'_> {
        Expected {
            extension: "telemetry",
            purpose: Purpose::Call,
            body,
            now,
        }
    }

    #[test]
    fn signed_context_round_trips_and_refuses_forged_expired_or_rebound_ones() -> Outcome {
        let now = 1_800_000_000;
        let original = context(now, b"{}");
        let header = sign(SECRET, &original).map_err(failed)?;
        assert_eq!(
            verify(SECRET, &header, expected(now, b"{}")).map_err(failed)?,
            original
        );
        // Still valid just before expiry, refused after.
        assert!(verify(SECRET, &header, expected(now + LIFETIME, b"{}")).is_ok());
        assert!(verify(SECRET, &header, expected(now + LIFETIME + 1, b"{}")).is_err());
        // A context signed too far in the future is not a longer-lived one.
        assert!(verify(SECRET, &header, expected(now - 60, b"{}")).is_err());
        // Another key, body, purpose or extension.
        let other = "abcdef0123456789abcdef0123456789";
        assert!(verify(other, &header, expected(now, b"{}")).is_err());
        assert!(verify(SECRET, &header, expected(now, b"{\"a\":1}")).is_err());
        for (extension, purpose) in [("telemetry", Purpose::Machine), ("cases", Purpose::Call)] {
            let rebound = Expected {
                extension,
                purpose,
                body: b"{}",
                now,
            };
            assert!(verify(SECRET, &header, rebound).is_err());
        }
        // A payload altered after signature, a truncated header and a short secret.
        let (payload, signature) = header.split_once('.').ok_or("two parts")?;
        let mut forged = unhex(payload).ok_or("hex")?;
        let position = forged.len() - 2;
        forged[position] ^= 1;
        let forged = format!("{}.{signature}", hex(&forged));
        for header in [forged.as_str(), payload, "", ".", "zz.zz"] {
            match verify(SECRET, header, expected(now, b"{}")) {
                Err(error) => assert_eq!(error.code, REJECTED),
                Ok(_) => return Err("Forged context accepted".into()),
            }
        }
        assert!(sign("short", &original).is_err());
        assert!(verify(SECRET, &"a".repeat(5000), expected(now, b"{}")).is_err());
        Ok(())
    }

    #[test]
    fn unknown_context_fields_are_refused_even_when_signed() -> Outcome {
        let now = 1_800_000_000;
        let mut value = serde_json::to_value(context(now, b"")).map_err(|e| e.to_string())?;
        value["role"] = serde_json::json!("owner");
        let payload = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
        let signature = mac(SECRET, &payload)
            .map_err(failed)?
            .finalize()
            .into_bytes();
        let header = format!("{}.{}", hex(&payload), hex(&signature));
        assert!(verify(SECRET, &header, expected(now, b"")).is_err());
        Ok(())
    }

    #[test]
    fn a_context_is_admitted_once_and_expired_nonces_are_forgotten() -> Outcome {
        let now = 1_800_000_000;
        let nonces = Nonces::default();
        let first = context(now, b"");
        nonces.admit(&first, now).map_err(failed)?;
        match nonces.admit(&first, now) {
            Err(error) => assert_eq!(error.code, REJECTED),
            Ok(()) => return Err("Replayed context accepted".into()),
        }
        for _ in 0..1100 {
            nonces.admit(&context(now, b""), now).map_err(failed)?;
        }
        let later = now + LIFETIME + 1;
        nonces.admit(&context(later, b""), later).map_err(failed)?;
        assert!(nonces.0.lock().map_err(|e| e.to_string())?.len() < 1100);
        Ok(())
    }

    #[test]
    fn patterns_match_whole_paths_only() {
        let pattern = "/api/v1/variables/{id}/history";
        assert!(matches(pattern, "/api/v1/variables/abc/history"));
        for path in [
            "/api/v1/variables//history",
            "/api/v1/variables/abc/history/extra",
            "/api/v1/variables/abc",
            "/api/v1/variables/abc/current",
            "/api/v2/variables/abc/history",
        ] {
            assert!(!matches(pattern, path));
        }
        assert!(matches("/api/v1/variables", "/api/v1/variables"));
        assert!(!matches("/api/v1/variables", "/api/v1/variables/"));
    }

    #[test]
    fn only_plain_relative_assets_of_known_kinds_are_served() {
        assert_eq!(asset("index.js"), Some("text/javascript; charset=utf-8"));
        assert_eq!(
            asset("chunks/public-Ab_1.js"),
            Some("text/javascript; charset=utf-8")
        );
        assert_eq!(asset("style.css"), Some("text/css; charset=utf-8"));
        for path in [
            "",
            "index.html",
            "index",
            "../index.js",
            "chunks/../../secret.js",
            "/index.js",
            "chunks//index.js",
            ".env.js",
            "a/b/c/d/e.js",
            "index.js?x=1",
            "index%2e.js",
            "index.js\0",
        ] {
            assert_eq!(asset(path), None, "{path}");
        }
    }

    #[test]
    fn foreign_error_codes_are_interned_only_when_well_formed() {
        assert_eq!(code("VARIABLE_IN_USE"), "VARIABLE_IN_USE");
        assert!(std::ptr::eq(
            code("VARIABLE_IN_USE"),
            code("VARIABLE_IN_USE")
        ));
        for text in ["", "lowercase", "WITH SPACE", &"A".repeat(65)] {
            assert_eq!(code(text), UNAVAILABLE);
        }
    }
}
