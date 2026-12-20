//! Reading the security journal and choosing its retention, for instance administrators.
//! Nothing here edits or removes an event.
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::{Date, Month, OffsetDateTime, Time};

use crate::{
    auth::{authenticate_mutation, authenticated_user, require_admin, require_allowed_origin},
    error::ApiError,
    journal::Event,
    postgres::{self, PgConnection},
    session::AuthSession,
    state::AppState,
};

const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 100;
/// Most events one export holds; beyond, the answer says it was cut.
const EXPORT_LIMIT: i64 = 10_000;
const RETENTION_KEY: &str = "security_retention_days";
/// Without a stored choice; the database function knows the same default.
const DEFAULT_RETENTION_DAYS: i64 = 365;
const MIN_RETENTION_DAYS: i64 = 30;
const MAX_RETENTION_DAYS: i64 = 3650;

/// Filters shared by the list and the export.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filters {
    /// Part of a name, an e-mail address or a client address.
    search: Option<String>,
    /// Part of the action code before its first dot.
    family: Option<String>,
    outcome: Option<String>,
    /// UTC instants: `from` included, `to` excluded.
    from: Option<String>,
    to: Option<String>,
}

// Written out: `serde(flatten)` ignores `deny_unknown_fields` and reads numbers as text.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageQuery {
    search: Option<String>,
    family: Option<String>,
    outcome: Option<String>,
    from: Option<String>,
    to: Option<String>,
    before: Option<String>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RetentionInput {
    days: i64,
}

#[derive(Serialize)]
pub struct Retention {
    days: i64,
}

#[derive(Debug, PartialEq)]
struct Selection {
    search: String,
    family: Option<String>,
    outcome: Option<String>,
    from: Option<OffsetDateTime>,
    to: Option<OffsetDateTime>,
}

fn invalid(field: &'static str) -> ApiError {
    ApiError::bad_request("invalid_filter", "Filtre invalide.", Some(field))
}

/// `2026-12-14T08:30:00Z`, with optional fractions of a second, ignored.
fn instant(value: &str) -> Option<OffsetDateTime> {
    let (date, time) = value.strip_suffix('Z')?.split_once('T')?;
    let time = match time.split_once('.') {
        Some((time, fraction))
            if (1..=9).contains(&fraction.len())
                && fraction.bytes().all(|b| b.is_ascii_digit()) =>
        {
            time
        }
        Some(_) => return None,
        None => time,
    };
    let part = |text: &str, from: usize, to: usize| -> Option<u16> {
        let digits = text.get(from..to)?;
        digits
            .bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| digits.parse().ok())?
    };
    let shape = |text: &str, length: usize, separator: u8, at: [usize; 2]| {
        text.len() == length && at.iter().all(|i| text.as_bytes()[*i] == separator)
    };
    if !shape(date, 10, b'-', [4, 7]) || !shape(time, 8, b':', [2, 5]) {
        return None;
    }
    let small = |text: &str, from: usize| part(text, from, from + 2)?.try_into().ok();
    let month = Month::try_from(small(date, 5)?).ok()?;
    let day = Date::from_calendar_date(part(date, 0, 4)?.into(), month, small(date, 8)?).ok()?;
    let hour = Time::from_hms(small(time, 0)?, small(time, 3)?, small(time, 6)?).ok()?;
    Some(day.with_time(hour).assume_utc())
}

impl Filters {
    fn selection(self) -> Result<Selection, ApiError> {
        let filled = |value: Option<String>| {
            value
                .map(|text| text.trim().to_owned())
                .filter(|text| !text.is_empty())
        };
        let search = filled(self.search).unwrap_or_default();
        if search.chars().count() > 120 || search.contains('\0') {
            return Err(invalid("search"));
        }
        let family = filled(self.family);
        if family.as_deref().is_some_and(|value| {
            value.len() > 40 || !value.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        }) {
            return Err(invalid("family"));
        }
        let outcome = filled(self.outcome);
        if outcome
            .as_deref()
            .is_some_and(|value| !matches!(value, "success" | "failure"))
        {
            return Err(invalid("outcome"));
        }
        let read = |value: Option<String>, field| match filled(value) {
            Some(text) => instant(&text).map(Some).ok_or_else(|| invalid(field)),
            None => Ok(None),
        };
        Ok(Selection {
            search,
            family,
            outcome,
            from: read(self.from, "from")?,
            to: read(self.to, "to")?,
        })
    }
}

/// An event identifier, as the previous page gave it.
fn cursor(value: &str) -> Option<i64> {
    (!value.is_empty() && value.len() <= 18 && value.bytes().all(|b| b.is_ascii_digit()))
        .then(|| value.parse().ok())
        .flatten()
        .filter(|id| *id > 0)
}

/// Newest first, as JSON built by the database.
async fn read(
    connection: &mut PgConnection,
    selection: &Selection,
    before: Option<i64>,
    limit: i64,
) -> Result<Vec<Value>, ApiError> {
    let rows = postgres::query_scalar::<_, String>(
        "SELECT json_build_object('id', id::text, \
         'createdAt', to_char(created_at AT TIME ZONE 'UTC', \
         'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), \
         'action', action, 'outcome', outcome, 'reason', reason, \
         'actorId', actor_id, 'actorEmail', actor_email, 'actorName', actor_name, \
         'subjectId', subject_id, 'subjectEmail', subject_email, 'subjectName', \
         subject_name, 'requestId', request_id, 'clientAddress', client_address, \
         'userAgent', user_agent, 'details', details)::text \
         FROM security_events \
         WHERE ($1 = '' OR strpos(lower(concat_ws(' ', actor_name, actor_email, \
         subject_name, subject_email, client_address)), lower($1)) > 0) \
         AND ($2::text IS NULL OR split_part(action, '.', 1) = $2) \
         AND ($3::text IS NULL OR outcome = $3) \
         AND ($4::timestamptz IS NULL OR created_at >= $4) \
         AND ($5::timestamptz IS NULL OR created_at < $5) \
         AND ($6::bigint IS NULL OR id < $6) \
         ORDER BY id DESC LIMIT $7",
    )
    .bind(&selection.search)
    .bind(&selection.family)
    .bind(&selection.outcome)
    .bind(selection.from)
    .bind(selection.to)
    .bind(before)
    .bind(limit)
    .fetch_all(connection)
    .await?;
    rows.iter()
        .map(|row| {
            serde_json::from_str(row)
                .map_err(|_| ApiError::Internal("stored security event".into()))
        })
        .collect()
}

pub async fn list(
    State(state): State<AppState>,
    auth_session: AuthSession,
    Query(query): Query<PageQuery>,
) -> Result<Json<Value>, ApiError> {
    require_admin(&authenticated_user(&auth_session).await?)?;
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(invalid("limit"));
    }
    let before = match query.before.as_deref() {
        Some(value) => Some(cursor(value).ok_or_else(|| invalid("before"))?),
        None => None,
    };
    let selection = Filters {
        search: query.search,
        family: query.family,
        outcome: query.outcome,
        from: query.from,
        to: query.to,
    }
    .selection()?;
    let mut connection = state.pool.acquire().await?;
    let mut events = read(&mut connection, &selection, before, limit + 1).await?;
    let more = events.len() as i64 > limit;
    if more {
        events.pop();
    }
    let next = more
        .then(|| events.last().map(|event| event["id"].clone()))
        .flatten();
    Ok(Json(json!({"events": events, "nextCursor": next})))
}

/// The file leaves the instance with names and addresses in it: taking it is an event,
/// written before the answer.
pub async fn export(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(filters): Json<Filters>,
) -> Result<Json<Value>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    let asked = [
        ("search", filters.search.clone()),
        ("family", filters.family.clone()),
        ("outcome", filters.outcome.clone()),
        ("from", filters.from.clone()),
        ("to", filters.to.clone()),
    ];
    let selection = filters.selection()?;
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let mut events = read(&mut tx, &selection, None, EXPORT_LIMIT + 1).await?;
    let truncated = events.len() as i64 > EXPORT_LIMIT;
    if truncated {
        events.pop();
    }
    let mut event = Event::new("journal.exported")
        .by(&actor)
        .detail("count", events.len() as i64);
    for (key, value) in asked {
        if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
            event = event.detail(key, value);
        }
    }
    if truncated {
        event = event.detail("truncated", true);
    }
    event.write(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"events": events, "truncated": truncated})))
}

async fn days(connection: &mut PgConnection) -> Result<i64, ApiError> {
    let stored = postgres::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
        .bind(RETENTION_KEY)
        .fetch_optional(connection)
        .await?;
    match stored {
        Some(days) => days
            .parse()
            .map_err(|_| ApiError::Internal("stored security retention".into())),
        None => Ok(DEFAULT_RETENTION_DAYS),
    }
}

pub async fn retention(
    State(state): State<AppState>,
    auth_session: AuthSession,
) -> Result<Json<Retention>, ApiError> {
    require_admin(&authenticated_user(&auth_session).await?)?;
    let mut connection = state.pool.acquire().await?;
    Ok(Json(Retention {
        days: days(&mut connection).await?,
    }))
}

/// 0 keeps events forever. Below 30 days the choice is refused here, and the database
/// function keeps the last 30 days whatever is stored.
pub async fn save_retention(
    State(state): State<AppState>,
    auth_session: AuthSession,
    headers: HeaderMap,
    Json(body): Json<RetentionInput>,
) -> Result<Json<Retention>, ApiError> {
    require_allowed_origin(&state, &headers)?;
    let actor = authenticate_mutation(&auth_session, &headers).await?;
    require_admin(&actor)?;
    if body.days != 0 && !(MIN_RETENTION_DAYS..=MAX_RETENTION_DAYS).contains(&body.days) {
        return Err(ApiError::bad_request(
            "invalid_retention",
            "La durée doit être 0 ou comprise entre 30 et 3650 jours.",
            Some("days"),
        ));
    }
    let mut tx = crate::db::authorized_administration(&state.pool, &actor).await?;
    let before = days(&mut tx).await?;
    if before != body.days {
        postgres::query(
            "INSERT INTO settings(key, value) VALUES ($1, $2) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(RETENTION_KEY)
        .bind(body.days.to_string())
        .execute(&mut *tx)
        .await?;
        Event::new("journal.retention_updated")
            .by(&actor)
            .change("days", before, body.days)
            .write(&mut tx)
            .await?;
    }
    tx.commit().await?;
    crate::journal::purge(&state.pool).await?;
    Ok(Json(Retention { days: body.days }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instants_are_strict_utc() {
        assert_eq!(
            instant("2026-12-14T08:30:05Z").map(OffsetDateTime::unix_timestamp),
            instant("2026-12-14T08:30:05.250Z").map(OffsetDateTime::unix_timestamp)
        );
        assert_eq!(
            instant("1970-01-02T00:00:01Z").map(OffsetDateTime::unix_timestamp),
            Some(86_401)
        );
        for bad in [
            "",
            "2026-12-14",
            "2026-12-14T08:30:05",
            "2026-12-14T08:30:05+01:00",
            "2026-13-14T08:30:05Z",
            "2026-02-30T08:30:05Z",
            "2026-12-14T25:30:05Z",
            "2026-12-14T08:30:05.Z",
            "2026-12-14T08:3é:05Z",
            "+026-12-14T08:30:05Z",
        ] {
            assert!(instant(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn malformed_filters_are_refused() {
        let family = |value: &str| Filters {
            family: Some(value.into()),
            ..Filters::default()
        };
        assert!(family("signin").selection().is_ok());
        assert!(family("Signin").selection().is_err());
        assert!(family("a.b").selection().is_err());
        assert!(
            Filters {
                outcome: Some("maybe".into()),
                ..Filters::default()
            }
            .selection()
            .is_err()
        );
        assert!(
            Filters {
                search: Some("x".repeat(121)),
                ..Filters::default()
            }
            .selection()
            .is_err()
        );
        assert_eq!(cursor("12"), Some(12));
        for bad in ["", "0", "-1", "1a", "1234567890123456789"] {
            assert_eq!(cursor(bad), None, "{bad}");
        }
    }
}
