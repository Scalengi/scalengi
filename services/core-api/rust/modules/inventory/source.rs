//! OData source of one inventory: configuration with an encrypted secret,
//! value conversion and the atomic write of a run. (ADR 0038) the feed
//! drives the inventory: its attributes come from the feed metadata and its objects are
//! exactly the feed rows.
//! Network calls never happen here inside a transaction: the application layer reads
//! the plan, fetches, then hands the rows back to `sync_apply`.
use super::public::{definition, validate_values, writable};
use crate::{
    error::{Error, Result},
    infrastructure::{
        database::{self as db, Param, Tx, id, json, text},
        odata::{Client, Credentials, EntitySet, Failure, Property},
        secrets::SecretBox,
    },
    modules::authorization::public::{self as auth, Actor},
    protocol::string,
};
use reqwest::Url;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// Rows of one run; also the organization's object capacity.
pub(crate) const MAX_ROWS: usize = 10_000;
/// A run that would remove at least this many fed objects, and more than one in five of
/// them, waits for a confirmation: a truncated answer looks exactly like that.
const LOSS_FLOOR: usize = 3;
const LOSS_SHARE: usize = 5;
const FEED_SHRUNK: &str = "ODATA_FEED_SHRUNK";
/// The same refused run once somebody confirmed the removal.
const SHRINK_ACCEPTED: &str = "ODATA_FEED_SHRINK_ACCEPTED";
const SCHEDULER: &str = "inventory-sources";

const SOURCE: &str = "SELECT service_url AS \"serviceUrl\",entity_set AS \"entitySet\",\
                      auth_kind AS \"authKind\",username,secret IS NOT NULL AS \"hasSecret\",\
                      key_property AS \"keyProperty\",mapping,schedule,\
                      schedule_every AS \"scheduleEvery\",version,\
                      (requested_at IS NOT NULL OR coalesce(lease_until>now(),false)) AS pending,\
                      next_run_at AS \"nextRunAt\",updated_at AS \"updatedAt\" \
                      FROM inventory_sources \
                      WHERE org_id=$1 AND inventory_id=$2";
const RUNS: &str = "SELECT id,trigger,status,created,updated,missing,error,\
                    error_detail AS \"errorDetail\",started_at AS \"startedAt\",\
                    finished_at AS \"finishedAt\" \
                    FROM inventory_source_runs \
                    WHERE org_id=$1 AND inventory_id=$2 \
                    ORDER BY started_at DESC,id \
                    LIMIT 20";

fn associated(a: &Actor, inventory: Uuid) -> Vec<u8> {
    let mut data = a.org.as_bytes().to_vec();
    data.extend_from_slice(inventory.as_bytes());
    data
}

/// The attribute that names an object: `title`, else the first attribute.
pub(crate) fn title_key(d: &Value) -> Option<String> {
    let attributes = d["attributes"].as_array()?;
    attributes
        .iter()
        .find(|a| a["key"] == "title")
        .or_else(|| attributes.first())
        .and_then(|a| a["key"].as_str())
        .map(str::to_owned)
}

fn manageable(a: &Actor, d: &Value) -> bool {
    a.can("odata.manage")
        && (d["restricted"] != true || matches!(d["access"].as_str(), Some("admin" | "edit")))
}

pub(crate) async fn source(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    encryption: bool,
) -> Result<Value> {
    let d = definition(tx, a, inventory).await?;
    let source = db::rows(tx, SOURCE, &[id(a.org), id(inventory)]).await?;
    // The service address, account, mapping and run history are for
    // the people who configure sources or inventories; others only learn that the
    // inventory is fed from outside.
    let writable =
        d["restricted"] != true || matches!(d["access"].as_str(), Some("admin" | "edit"));
    if !(a.can("odata.manage") || a.can("inventory.configure")) {
        return Ok(json!({
            "source": null,
            "runs": [],
            "impact": { "objects": 0, "linkedObjects": 0, "attributes": 0 },
            "manageable": false,
            "canSync": a.can("odata.manage") && writable && !source.is_empty(),
            "encryption": false,
            "external": !source.is_empty(),
        }));
    }
    let runs = db::rows(tx, RUNS, &[id(a.org), id(inventory)]).await?;
    // What connecting the feed replaces, for the confirmation.
    let impact = db::one(
        tx,
        "SELECT count(*)::int AS objects,\
         count(*) FILTER (WHERE EXISTS(SELECT 1 FROM modeling_process_links l \
         WHERE l.org_id=o.org_id AND l.target_object_id=o.id))::int AS linked \
         FROM inventory_objects o \
         WHERE o.org_id=$1 AND o.inventory_id=$2",
        &[id(a.org), id(inventory)],
    )
    .await?;
    let attributes = d["attributes"].as_array().map_or(0, Vec::len);
    let external = !source.is_empty();
    Ok(json!({
        "source": source.into_iter().next(),
        "runs": runs,
        "impact": { "objects": impact["objects"], "linkedObjects": impact["linked"], "attributes": attributes },
        "manageable": manageable(a, &d),
        "canSync": a.can("odata.manage") && writable,
        "encryption": encryption,
        "external": external,
    }))
}

fn reject(failure: Failure, status: u16) -> Error {
    Error::new(status, failure.code)
}

fn credentials(kind: &str, username: &str, secret: Option<String>) -> Result<Credentials> {
    Ok(match (kind, secret) {
        ("none", _) => Credentials::None,
        ("basic", Some(password)) if !username.is_empty() => Credentials::Basic {
            username: username.to_owned(),
            password,
        },
        ("bearer", Some(token)) => Credentials::Bearer(token),
        ("basic" | "bearer", _) => return Err(Error::new(409, "ODATA_SECRET_REQUIRED")),
        _ => return Err(Error::invalid()),
    })
}

/// Stored secret, opened only for the same authentication kind and the same service
/// origin: a changed host never receives the stored credential.
async fn stored_secret(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    kind: &str,
    service: &Url,
    secrets: Option<&SecretBox>,
) -> Result<Option<String>> {
    let rows = db::rows(
        tx,
        "SELECT service_url,auth_kind,encode(secret,'hex') AS secret \
         FROM inventory_sources \
         WHERE org_id=$1 AND inventory_id=$2",
        &[id(a.org), id(inventory)],
    )
    .await?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let (Some(hex), Ok(previous)) = (
        row["secret"].as_str(),
        Url::parse(string(row, "service_url")?),
    ) else {
        return Ok(None);
    };
    let same = previous.scheme() == service.scheme()
        && previous.host_str() == service.host_str()
        && previous.port_or_known_default() == service.port_or_known_default();
    if row["auth_kind"] != kind || !same {
        return Ok(None);
    }
    let secrets = secrets.ok_or_else(|| Error::new(409, "ODATA_SECRET_UNREADABLE"))?;
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|_| Error::internal()))
        .collect::<Result<Vec<_>>>()?;
    let plain = secrets.open(&associated(a, inventory), &bytes)?;
    Ok(Some(
        String::from_utf8(plain).map_err(|_| Error::new(409, "ODATA_SECRET_UNREADABLE"))?,
    ))
}

/// Service and credentials of a discovery or a preview (configure right).
pub(crate) async fn connection(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    v: &Value,
    client: &Client,
    secrets: Option<&SecretBox>,
) -> Result<(Url, Credentials, Value)> {
    a.require("odata.manage")?;
    let d = writable(tx, a, inventory).await?;
    let service = client
        .service(string(v, "serviceUrl")?)
        .map_err(|f| reject(f, 400))?;
    let kind = string(v, "authKind")?;
    let secret = match v["secret"].as_str() {
        Some(secret) => Some(secret.to_owned()),
        None if kind == "none" => None,
        None => stored_secret(tx, a, inventory, kind, &service, secrets).await?,
    };
    let credentials = credentials(kind, string(v, "username")?, secret)?;
    Ok((service, credentials, d))
}

pub(crate) async fn save_source(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    v: &Value,
    client: &Client,
    secrets: Option<&SecretBox>,
) -> Result<Value> {
    a.require("odata.manage")?;
    writable(tx, a, inventory).await?;
    let service = client
        .service(string(v, "serviceUrl")?)
        .map_err(|f| reject(f, 400))?;
    let current = db::rows(
        tx,
        "SELECT version,schedule,schedule_every AS every \
         FROM inventory_sources \
         WHERE org_id=$1 AND inventory_id=$2 FOR UPDATE",
        &[id(a.org), id(inventory)],
    )
    .await?;
    match current.first() {
        Some(row) if row["version"] != v["expectedVersion"] => {
            return Err(Error::new(409, "INVENTORY_SOURCE_VERSION_CONFLICT"));
        }
        None if !v["expectedVersion"].is_null() => {
            return Err(Error::new(409, "INVENTORY_SOURCE_VERSION_CONFLICT"));
        }
        _ => {}
    }
    let kind = string(v, "authKind")?;
    let username = if kind == "basic" {
        string(v, "username")?
    } else {
        ""
    };
    if kind == "basic" && username.trim().is_empty() {
        return Err(Error::new(400, "ODATA_USERNAME_REQUIRED"));
    }
    // Sealed secret as hexadecimal for the SQL `decode`; None clears it.
    let sealed: Option<String> = match (kind, v["secret"].as_str()) {
        ("none", _) => None,
        (_, Some(secret)) => {
            let secrets = secrets.ok_or_else(|| Error::new(409, "ODATA_ENCRYPTION_UNAVAILABLE"))?;
            let bytes = secrets.seal(&associated(a, inventory), secret.as_bytes())?;
            Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
        }
        (_, None) => {
            let kept = stored_secret(tx, a, inventory, kind, &service, secrets)
                .await?
                .ok_or_else(|| Error::new(409, "ODATA_SECRET_REQUIRED"))?;
            let secrets = secrets.ok_or_else(|| Error::new(409, "ODATA_ENCRYPTION_UNAVAILABLE"))?;
            let bytes = secrets.seal(&associated(a, inventory), kept.as_bytes())?;
            Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
        }
    };
    // Every N minutes (at least 15), hours or days, or on request.
    let schedule = string(v, "schedule")?;
    let every = v["scheduleEvery"].as_i64().unwrap_or(1);
    if !(1..=999).contains(&every) || (schedule == "minutes" && every < 15) {
        return Err(Error::invalid());
    }
    let rescheduled = current
        .first()
        .is_none_or(|row| row["schedule"] != schedule || row["every"] != json!(every));
    let params = [
        id(a.org),
        id(inventory),
        text(service.as_str()),
        text(string(v, "entitySet")?),
        text(kind),
        text(username),
        Param::Text(sealed),
        text(string(v, "keyProperty")?),
        json(&json!([])),
        text(schedule),
        id(a.user),
        Param::Bool(rescheduled),
        Param::Int(every),
    ];
    db::execute(
        tx,
        "INSERT INTO inventory_sources(org_id,inventory_id,service_url,entity_set,\
         auth_kind,username,secret,key_property,mapping,schedule,schedule_every,\
         configured_by,requested_by,requested_at,next_run_at) \
         VALUES($1,$2,$3,$4,$5,$6,decode($7,'hex'),$8,$9,$10,$13::int::smallint,$11,$11,\
         clock_timestamp(),now()+scalengi_source_interval($10,$13::int)) \
         ON CONFLICT(org_id,inventory_id) \
         DO UPDATE SET service_url=excluded.service_url,entity_set=excluded.entity_set,\
         auth_kind=excluded.auth_kind,username=excluded.username,secret=excluded.secret,\
         key_property=excluded.key_property,schedule=excluded.schedule,\
         schedule_every=excluded.schedule_every,configured_by=excluded.configured_by,\
         requested_by=excluded.requested_by,requested_at=excluded.requested_at,\
         mapping=CASE WHEN (inventory_sources.service_url,inventory_sources.entity_set,\
         inventory_sources.key_property) IS DISTINCT FROM (excluded.service_url,\
         excluded.entity_set,excluded.key_property) THEN excluded.mapping \
         ELSE inventory_sources.mapping END,\
         next_run_at=CASE WHEN $12 THEN excluded.next_run_at ELSE \
         inventory_sources.next_run_at END,version=inventory_sources.version+1,\
         updated_at=clock_timestamp()",
        &params,
    )
    .await?;
    // Where the feed comes from and how often, never the secret.
    auth::audit_detail(
        tx,
        a,
        "inventory.source.saved",
        inventory,
        None,
        json!({"creation":current.is_empty(),"serviceUrl":service.as_str(),"entitySet":v["entitySet"],"authKind":kind,"schedule":schedule,"scheduleEvery":every}),
    )
    .await?;
    // Saving connects the feed; the first run replaces the inventory at once.
    source(tx, a, inventory, secrets.is_some()).await
}

pub(crate) async fn delete_source(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    encryption: bool,
) -> Result<Value> {
    a.require("odata.manage")?;
    writable(tx, a, inventory).await?;
    // Objects stay; their links to the source keys go with it (cascade).
    db::one(
        tx,
        "DELETE FROM inventory_sources \
         WHERE org_id=$1 AND inventory_id=$2 \
         RETURNING inventory_id",
        &[id(a.org), id(inventory)],
    )
    .await?;
    auth::audit(tx, a, "inventory.source.deleted", inventory).await?;
    source(tx, a, inventory, encryption).await
}

pub(crate) async fn request_sync(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    accepted: Option<Uuid>,
    encryption: bool,
) -> Result<Value> {
    // Synchronizing is configuring the source.
    a.require("odata.manage")?;
    writable(tx, a, inventory).await?;
    if let Some(run) = accepted {
        // Only the last run: what was confirmed is what the screen showed.
        let changed = db::execute(
            tx,
            "UPDATE inventory_source_runs SET error=$4 \
             WHERE org_id=$1 AND inventory_id=$2 AND id=$3 AND error=$5 \
             AND id=(SELECT id FROM inventory_source_runs \
             WHERE org_id=$1 AND inventory_id=$2 ORDER BY started_at DESC,id LIMIT 1)",
            &[
                id(a.org),
                id(inventory),
                id(run),
                text(SHRINK_ACCEPTED),
                text(FEED_SHRUNK),
            ],
        )
        .await?;
        if changed == 0 {
            return Err(Error::new(409, "INVENTORY_SOURCE_VERSION_CONFLICT"));
        }
        auth::audit(tx, a, "inventory.source.removal.accepted", inventory).await?;
    }
    db::one(
        tx,
        "UPDATE inventory_sources \
         SET requested_at=clock_timestamp(),requested_by=$3 \
         WHERE org_id=$1 AND inventory_id=$2 \
         RETURNING inventory_id",
        &[id(a.org), id(inventory), id(a.user)],
    )
    .await?;
    auth::audit(tx, a, "inventory.source.sync.requested", inventory).await?;
    source(tx, a, inventory, encryption).await
}

/// Whether losing `lost` of `fed` objects looks like a truncated answer.
fn suspicious_loss(lost: usize, fed: usize) -> bool {
    lost >= LOSS_FLOOR && lost * LOSS_SHARE > fed
}

/// Objects somebody agreed to lose: the refused run just before the current one.
async fn accepted_loss(tx: &mut Tx, a: &Actor, inventory: Uuid) -> Result<usize> {
    let last = db::rows(
        tx,
        "SELECT error,error_detail AS detail FROM inventory_source_runs \
         WHERE org_id=$1 AND inventory_id=$2 AND status<>'running' \
         ORDER BY started_at DESC,id LIMIT 1",
        &[id(a.org), id(inventory)],
    )
    .await?;
    Ok(last
        .first()
        .filter(|run| run["error"] == SHRINK_ACCEPTED)
        .and_then(|run| run["detail"].as_str()?.split('/').next()?.parse().ok())
        .unwrap_or(0))
}

// ---------- Conversion ----------

/// `/Date(1700000000000)/` or `/Date(1700000000000+0100)/` (OData v2) → ISO 8601 UTC.
fn v2_date(value: &str) -> Option<String> {
    let inner = value.strip_prefix("/Date(")?.strip_suffix(")/")?;
    let digits = inner
        .char_indices()
        .skip(1)
        .find(|(_, c)| *c == '+' || *c == '-')
        .map_or(inner, |(i, _)| &inner[..i]);
    let millis: i64 = digits.parse().ok()?;
    let seconds = millis.div_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (proleptic Gregorian).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    ))
}

fn truncate(mut value: String) -> String {
    if let Some((index, _)) = value.char_indices().nth(20_000) {
        value.truncate(index);
    }
    value
}

/// One source value to one attribute type; `Err` names the reason code.
pub(crate) fn convert(value: &Value, kind: &str) -> std::result::Result<Value, &'static str> {
    let text = |s: &str| s.trim().to_lowercase();
    Ok(match (kind, value) {
        (_, Value::Null) => Value::Null,
        (_, Value::Object(_) | Value::Array(_)) => return Err("ODATA_VALUE_UNSUPPORTED"),
        ("text" | "long_text", Value::String(s)) => {
            Value::String(truncate(v2_date(s).unwrap_or_else(|| s.clone())))
        }
        ("text" | "long_text", Value::Number(n)) => Value::String(n.to_string()),
        ("text" | "long_text", Value::Bool(b)) => Value::String(b.to_string()),
        ("number", Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => {
            Value::Number(n.clone())
        }
        ("number", Value::String(s)) if s.trim().is_empty() => Value::Null,
        ("number", Value::String(s)) => {
            let s = s.trim();
            if let Ok(i) = s.parse::<i64>() {
                json!(i)
            } else {
                s.parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite())
                    .and_then(serde_json::Number::from_f64)
                    .map(Value::Number)
                    .ok_or("ODATA_VALUE_INVALID")?
            }
        }
        ("number", Value::Bool(b)) => json!(i32::from(*b)),
        ("boolean", Value::Bool(b)) => Value::Bool(*b),
        ("boolean", Value::Number(n)) => Value::Bool(n.as_f64().is_some_and(|f| f != 0.0)),
        ("boolean", Value::String(s)) if s.trim().is_empty() => Value::Null,
        ("boolean", Value::String(s)) => match text(s).as_str() {
            "true" | "1" | "oui" | "yes" | "vrai" | "si" | "sí" => Value::Bool(true),
            "false" | "0" | "non" | "no" | "faux" => Value::Bool(false),
            _ => return Err("ODATA_VALUE_INVALID"),
        },
        _ => return Err("ODATA_VALUE_INVALID"),
    })
}

fn source_key(value: Option<&Value>) -> Option<String> {
    let key = match value? {
        Value::String(s) => s.trim().to_owned(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    (!key.is_empty() && key.chars().count() <= 500).then_some(key)
}

// ---------- Structure ----------

/// Attribute type of one feed property; `None` leaves the property out (collections,
/// complex and navigation types, binary and spatial values).
pub(crate) fn attribute_type(edm: &str) -> Option<&'static str> {
    Some(match edm {
        "Edm.String" | "Edm.Guid" | "Edm.Date" | "Edm.DateTime" | "Edm.DateTimeOffset"
        | "Edm.TimeOfDay" | "Edm.Time" | "Edm.Duration" => "text",
        "Edm.Int16" | "Edm.Int32" | "Edm.Int64" | "Edm.Byte" | "Edm.SByte" | "Edm.Decimal"
        | "Edm.Double" | "Edm.Single" => "number",
        "Edm.Boolean" => "boolean",
        _ => return None,
    })
}

/// Attribute key of a property name: letters, digits and `_`, starting with a letter,
/// at most 64 characters, unique in the inventory.
pub(crate) fn attribute_key(property: &str, taken: &HashSet<String>) -> String {
    let mut base: String = property
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if !base.starts_with(|c: char| c.is_ascii_alphabetic()) {
        base.insert(0, 'p');
    }
    base.truncate(60);
    if matches!(base.as_str(), "constructor" | "prototype") {
        base.push('_');
    }
    let mut key = base.clone();
    let mut n = 2;
    while taken.contains(&key) {
        key = format!("{base}_{n}");
        n += 1;
    }
    key
}

const TITLE_NAMES: [&str; 8] = [
    "title",
    "name",
    "label",
    "displayname",
    "nom",
    "libelle",
    "libellé",
    "description",
];

/// Attributes of the inventory derived from the entity set: the title first, then the
/// key, then the other properties in their declared order, 100 at most. Attribute ids
/// are kept by key so saved lists and columns survive a refresh.
pub(crate) fn derive(
    set: &EntitySet,
    key_property: &str,
    previous: &[Value],
) -> std::result::Result<(Vec<Value>, Vec<Mapped>), Failure> {
    let key = set
        .properties
        .iter()
        .find(|p| p.name == key_property)
        .ok_or_else(|| Failure::with("ODATA_KEY_MISSING", key_property.to_owned()))?;
    if attribute_type(&key.kind).is_none() {
        return Err(Failure::with("ODATA_KEY_UNSUPPORTED", key.name.clone()));
    }
    let mut taken = HashSet::new();
    let mut fields: Vec<(&Property, String, &'static str)> = Vec::new();
    for property in &set.properties {
        let Some(kind) = attribute_type(&property.kind) else {
            continue;
        };
        if fields.iter().any(|(p, ..)| p.name == property.name) {
            continue;
        }
        let key = attribute_key(&property.name, &taken);
        taken.insert(key.clone());
        fields.push((property, key, kind));
    }
    let lower = |s: &str| s.to_lowercase();
    let title = fields
        .iter()
        .position(|(_, k, _)| k == "title")
        .or_else(|| {
            TITLE_NAMES.iter().find_map(|name| {
                fields
                    .iter()
                    .position(|(p, _, kind)| *kind == "text" && lower(&p.name) == *name)
            })
        })
        .or_else(|| {
            fields
                .iter()
                .position(|(p, _, kind)| *kind == "text" && p.name != key_property)
        })
        .or_else(|| fields.iter().position(|(p, ..)| p.name == key_property))
        .ok_or_else(|| Failure::new("ODATA_KEY_UNSUPPORTED"))?;
    let mut ordered = vec![fields.remove(title)];
    if let Some(index) = fields.iter().position(|(p, ..)| p.name == key_property) {
        ordered.push(fields.remove(index));
    }
    ordered.extend(fields);
    ordered.truncate(100);
    let mut attributes = Vec::new();
    let mut mapping = Vec::new();
    for (property, key, kind) in ordered {
        let id = previous
            .iter()
            .find(|a| a["key"] == key.as_str())
            .and_then(|a| a["id"].as_str())
            .and_then(|id| Uuid::parse_str(id).ok())
            .unwrap_or_else(Uuid::new_v4);
        let required = property.name == key_property;
        let label: String = property.name.chars().take(120).collect();
        attributes.push(json!({
            "id": id, "key": key, "label": label, "type": kind, "required": required,
        }));
        mapping.push((property.name.clone(), key, kind.to_owned(), required));
    }
    Ok((attributes, mapping))
}

/// (property, attribute, attribute type, required)
type Mapped = (String, String, String, bool);

/// Connection of a stored source or of the form, before its structure is read.
pub(crate) struct Feed {
    pub service: Url,
    pub credentials: Credentials,
    pub entity_set: String,
    pub key_property: String,
    version: Value,
    previous: Vec<Value>,
}
impl Feed {
    /// The plan of a run from the feed's metadata.
    pub fn plan(self, sets: &[EntitySet]) -> std::result::Result<Plan, Failure> {
        let set = sets
            .iter()
            .find(|s| s.name == self.entity_set)
            .ok_or_else(|| Failure::with("ODATA_ENTITY_SET_MISSING", self.entity_set.clone()))?;
        let (attributes, mapping) = derive(set, &self.key_property, &self.previous)?;
        Ok(Plan {
            service: self.service,
            credentials: self.credentials,
            entity_set: self.entity_set,
            key_property: self.key_property,
            version: self.version,
            attributes,
            mapping,
        })
    }
}

/// The plan of a run: what to fetch and how to write it, read by the run's actor.
pub(crate) struct Plan {
    pub service: Url,
    pub credentials: Credentials,
    pub entity_set: String,
    pub key_property: String,
    version: Value,
    /// Attributes the inventory takes from the feed.
    pub attributes: Vec<Value>,
    mapping: Vec<Mapped>,
}
impl Plan {
    pub fn select(&self) -> Vec<String> {
        let mut select = vec![self.key_property.clone()];
        for (property, ..) in &self.mapping {
            if !select.contains(property) {
                select.push(property.clone());
            }
        }
        select
    }
    /// Attributes with the property each one comes from, for the preview.
    pub fn fields(&self) -> Vec<Value> {
        self.attributes
            .iter()
            .zip(&self.mapping)
            .map(|(a, (property, ..))| {
                json!({ "key": a["key"], "label": a["label"], "type": a["type"], "property": property })
            })
            .collect()
    }
    /// Key and converted values of one source row; empty values are left out.
    pub fn row(
        &self,
        row: &Map<String, Value>,
    ) -> std::result::Result<(String, Map<String, Value>), Failure> {
        let key = source_key(row.get(&self.key_property))
            .ok_or_else(|| Failure::with("ODATA_KEY_MISSING", self.key_property.clone()))?;
        let mut values = Map::new();
        for (property, attribute, kind, required) in &self.mapping {
            let value = convert(row.get(property).unwrap_or(&Value::Null), kind)
                .map_err(|code| Failure::with(code, property.clone()))?;
            let empty = value.is_null() || value == "";
            if *required && empty {
                return Err(Failure::with("ODATA_VALUE_REQUIRED", property.clone()));
            }
            if !empty {
                values.insert(attribute.clone(), value);
            }
        }
        Ok((key, values))
    }
}

fn feed_from(d: &Value, v: &Value, service: Url, credentials: Credentials) -> Result<Feed> {
    Ok(Feed {
        service,
        credentials,
        entity_set: string(v, "entitySet")?.to_owned(),
        key_property: string(v, "keyProperty")?.to_owned(),
        version: v["version"].clone(),
        previous: d["attributes"].as_array().cloned().unwrap_or_default(),
    })
}

/// Preview: same feed, built from the form rather than the stored source.
pub(crate) fn preview_feed(
    d: &Value,
    v: &Value,
    service: Url,
    credentials: Credentials,
) -> Result<Feed> {
    feed_from(d, v, service, credentials)
}

/// Feed of a stored source, read by the run's actor (editing right, re-evaluated).
pub(crate) async fn sync_plan(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    client: &Client,
    secrets: Option<&SecretBox>,
) -> Result<Feed> {
    // Synchronizing is configuring the source.
    a.require("odata.manage")?;
    let d = writable(tx, a, inventory).await?;
    let stored = db::one(tx, SOURCE, &[id(a.org), id(inventory)]).await?;
    let service = client
        .service(string(&stored, "serviceUrl")?)
        .map_err(|f| reject(f, 409))?;
    let kind = string(&stored, "authKind")?;
    let secret = if kind == "none" {
        None
    } else {
        stored_secret(tx, a, inventory, kind, &service, secrets).await?
    };
    let credentials = credentials(kind, string(&stored, "username")?, secret)?;
    feed_from(&d, &stored, service, credentials)
}

pub(crate) struct Counts {
    pub created: usize,
    pub updated: usize,
    /// Objects removed because the feed no longer has them.
    pub missing: u64,
}

/// Comparable title of an object, to recognise an object entered by hand in the feed.
fn title_of(values: &Value, key: Option<&str>) -> Option<String> {
    match &values[key?] {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_lowercase()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// Removes the references other inventories hold to objects about to be deleted, as
/// deleting an object by hand would leave them dangling.
async fn detach_references(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    removed: &[Uuid],
) -> Result<()> {
    let references = db::rows(
        tx,
        "SELECT r.source_id AS source,r.attribute_id AS attribute,r.target_id AS target,\
         o.values,d.attributes \
         FROM inventory_relations r \
         JOIN inventory_objects o ON o.org_id=r.org_id AND o.id=r.source_id \
         JOIN inventory_definitions d ON d.org_id=r.org_id AND d.id=r.inventory_id \
         WHERE r.org_id=$1 AND r.target_id=ANY($2) AND r.inventory_id<>$3",
        &[id(a.org), Param::Ids(removed.to_vec()), id(inventory)],
    )
    .await?;
    let mut changed: HashMap<Uuid, Value> = HashMap::new();
    for row in references {
        let source = auth::uuid(&row["source"])?;
        let target = string(&row, "target")?.to_owned();
        let Some(key) = row["attributes"].as_array().and_then(|attrs| {
            attrs
                .iter()
                .find(|attr| attr["id"] == row["attribute"])
                .and_then(|attr| attr["key"].as_str())
        }) else {
            continue;
        };
        let values = changed
            .entry(source)
            .or_insert_with(|| row["values"].clone());
        let Some(map) = values.as_object_mut() else {
            continue;
        };
        let keep = match map.get_mut(key) {
            Some(Value::String(s)) => *s != target,
            Some(Value::Array(items)) => {
                items.retain(|item| item.as_str() != Some(target.as_str()));
                !items.is_empty()
            }
            _ => true,
        };
        if !keep {
            map.remove(key);
        }
    }
    for (source, values) in changed {
        db::execute(
            tx,
            "UPDATE inventory_objects \
             SET values=$3,version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(source), json(&values)],
        )
        .await?;
    }
    db::execute(
        tx,
        "DELETE FROM inventory_relations \
         WHERE org_id=$1 AND (target_id=ANY($2) OR source_id=ANY($2))",
        &[id(a.org), Param::Ids(removed.to_vec())],
    )
    .await?;
    Ok(())
}

/// Writes one run atomically, as the actor: the inventory takes the feed's
/// attributes and exactly its rows. Objects keep their identity, and so their diagram
/// links, when their source key matches, or, for an object entered by hand, when its
/// title matches the row's title; the others are deleted. Any invalid row cancels the
/// whole run.
pub(crate) async fn sync_apply(
    tx: &mut Tx,
    a: &Actor,
    inventory: Uuid,
    plan: &Plan,
    rows: Vec<(String, Map<String, Value>)>,
) -> Result<std::result::Result<Counts, Failure>> {
    // Synchronizing is configuring the source.
    a.require("odata.manage")?;
    let d = writable(tx, a, inventory).await?;
    let current = db::one(
        tx,
        "SELECT version,mapping='[]'::jsonb AS fresh \
         FROM inventory_sources \
         WHERE org_id=$1 AND inventory_id=$2 FOR UPDATE",
        &[id(a.org), id(inventory)],
    )
    .await?;
    if current["version"] != plan.version {
        return Ok(Err(Failure::new("ODATA_SOURCE_CHANGED")));
    }
    let mut keys = HashSet::new();
    for (key, _) in &rows {
        if !keys.insert(key.clone()) {
            return Ok(Err(Failure::with("ODATA_KEY_DUPLICATE", key.clone())));
        }
    }
    let structure = Value::Array(plan.attributes.clone());
    let mut fed = d.clone();
    fed["attributes"] = structure.clone();
    let previous_title = title_key(&d);
    let title = title_key(&fed);
    let existing = db::rows(
        tx,
        "SELECT o.id,o.values,so.source_key AS key \
         FROM inventory_objects o \
         LEFT JOIN inventory_source_objects so ON so.org_id=o.org_id \
         AND so.object_id=o.id \
         WHERE o.org_id=$1 AND o.inventory_id=$2 \
         ORDER BY o.created_at,o.id",
        &[id(a.org), id(inventory)],
    )
    .await?;
    let mut keyed: HashMap<String, (Uuid, Value)> = HashMap::new();
    let mut loose: HashMap<String, Vec<Uuid>> = HashMap::new();
    let mut all = Vec::new();
    for row in existing {
        let object = auth::uuid(&row["id"])?;
        all.push(object);
        match row["key"].as_str() {
            Some(key) => {
                keyed.insert(key.to_owned(), (object, row["values"].clone()));
            }
            None => {
                if let Some(title) = title_of(&row["values"], previous_title.as_deref()) {
                    loose.entry(title).or_default().push(object);
                }
            }
        }
    }
    // An empty answer from a service under maintenance must not wipe the inventory and
    // its diagram links: the run fails and the objects stay as they are.
    if rows.is_empty() && !all.is_empty() {
        return Ok(Err(Failure::new("ODATA_FEED_EMPTY")));
    }
    for list in loose.values_mut() {
        list.reverse();
    }
    let mut kept = HashSet::new();
    let mut created = Vec::new();
    let mut updated = Vec::new();
    let mut adopted = Vec::new();
    for (key, values) in rows {
        let values = Value::Object(values);
        let matched = match keyed.get(&key) {
            Some((object, before)) => Some((*object, Some(before))),
            None => title_of(&values, title.as_deref())
                .and_then(|t| loose.get_mut(&t))
                .and_then(Vec::pop)
                .map(|object| (object, None)),
        };
        let object = matched.map_or_else(Uuid::new_v4, |(object, _)| object);
        if let Err(error) = validate_values(tx, a, &fed, object, &values, &json!({})).await {
            return Ok(Err(Failure::with("ODATA_VALUE_INVALID", error.code)));
        }
        match matched {
            Some((object, Some(before))) => {
                kept.insert(object);
                if *before != values {
                    updated.push(json!({ "id": object, "values": values }));
                }
            }
            Some((object, None)) => {
                kept.insert(object);
                adopted.push(json!({ "id": object, "key": key }));
                updated.push(json!({ "id": object, "values": values }));
            }
            None => created.push(json!({ "id": object, "key": key, "values": values })),
        }
    }
    let removed: Vec<Uuid> = all.into_iter().filter(|o| !kept.contains(o)).collect();
    // A partial answer must not remove objects either: their diagram links would not come
    // back with the next complete one. Connecting another feed was confirmed on screen.
    let fed_before = keyed.len();
    let lost = keyed.values().filter(|(o, _)| !kept.contains(o)).count();
    if current["fresh"] != true
        && suspicious_loss(lost, fed_before)
        && lost > accepted_loss(tx, a, inventory).await?
    {
        return Ok(Err(Failure::with(
            FEED_SHRUNK,
            format!("{lost}/{fed_before}"),
        )));
    }
    if created.len() > removed.len() {
        let row = db::one(
            tx,
            "SELECT count(*) AS objects FROM inventory_objects WHERE org_id=$1",
            &[id(a.org)],
        )
        .await?;
        let total = row["objects"].as_u64().unwrap_or(u64::MAX);
        if total + (created.len() - removed.len()) as u64 > MAX_ROWS as u64 {
            return Ok(Err(Failure::new("CAPACITY_REACHED")));
        }
    }
    let reshaped = d["attributes"] != structure;
    if reshaped {
        // The feed brings no relation: the inventory's own relations go with its old attributes.
        db::execute(
            tx,
            "DELETE FROM inventory_relations WHERE org_id=$1 AND inventory_id=$2",
            &[id(a.org), id(inventory)],
        )
        .await?;
        db::execute(
            tx,
            "DELETE FROM inventory_relation_types WHERE org_id=$1 AND inventory_id=$2",
            &[id(a.org), id(inventory)],
        )
        .await?;
        db::execute(
            tx,
            "UPDATE inventory_definitions \
             SET attributes=$3,version=version+1,updated_at=clock_timestamp() \
             WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(inventory), json(&structure)],
        )
        .await?;
    }
    if !removed.is_empty() {
        detach_references(tx, a, inventory, &removed).await?;
        // Diagram links and source keys of these objects go with them (cascade).
        db::execute(
            tx,
            "DELETE FROM inventory_objects WHERE org_id=$1 AND inventory_id=$2 AND id=ANY($3)",
            &[id(a.org), id(inventory), Param::Ids(removed.clone())],
        )
        .await?;
    }
    for chunk in created.chunks(1000) {
        let batch = Value::Array(chunk.to_vec());
        db::execute(
            tx,
            "INSERT INTO inventory_objects(org_id,inventory_id,id,values) \
             SELECT $1,$2,(x->>'id')::uuid,x->'values' \
             FROM jsonb_array_elements($3) x",
            &[id(a.org), id(inventory), json(&batch)],
        )
        .await?;
    }
    for chunk in created.chunks(1000).chain(adopted.chunks(1000)) {
        db::execute(
            tx,
            "INSERT INTO inventory_source_objects(org_id,inventory_id,object_id,source_key) \
             SELECT $1,$2,(x->>'id')::uuid,x->>'key' \
             FROM jsonb_array_elements($3) x",
            &[
                id(a.org),
                id(inventory),
                json(&Value::Array(chunk.to_vec())),
            ],
        )
        .await?;
    }
    for chunk in updated.chunks(1000) {
        db::execute(
            tx,
            "UPDATE inventory_objects o \
             SET values=x->'values',version=o.version+1,updated_at=clock_timestamp() \
             FROM jsonb_array_elements($3) x \
             WHERE o.org_id=$1 AND o.inventory_id=$2 AND o.id=(x->>'id')::uuid",
            &[
                id(a.org),
                id(inventory),
                json(&Value::Array(chunk.to_vec())),
            ],
        )
        .await?;
    }
    db::execute(
        tx,
        "UPDATE inventory_source_objects \
         SET missing=false,seen_at=clock_timestamp() \
         WHERE org_id=$1 AND inventory_id=$2",
        &[id(a.org), id(inventory)],
    )
    .await?;
    let mapping: Vec<Value> = plan
        .mapping
        .iter()
        .map(|(property, attribute, ..)| json!({ "property": property, "attribute": attribute }))
        .collect();
    db::execute(
        tx,
        "UPDATE inventory_sources SET mapping=$3 WHERE org_id=$1 AND inventory_id=$2",
        &[id(a.org), id(inventory), json(&Value::Array(mapping))],
    )
    .await?;
    let missing = removed.len() as u64;
    auth::audit_detail(
        tx,
        a,
        "inventory.source.synced",
        inventory,
        None,
        json!({"created":created.len(),"updated":updated.len(),"removed":missing,"structure":reshaped}),
    )
    .await?;
    Ok(Ok(Counts {
        created: created.len(),
        updated: updated.len(),
        missing,
    }))
}

// ---------- Scheduler (no user scope, declared by the transaction) ----------

pub(crate) struct Claimed {
    pub org: Uuid,
    pub inventory: Uuid,
    pub actor: Uuid,
    pub run: Uuid,
}

async fn scheduler(pool: &sqlx_postgres::PgPool) -> Result<Tx> {
    let mut tx = pool.begin().await?;
    db::execute(
        &mut tx,
        "SELECT set_config('app.delivery',$1,true)",
        &[text(SCHEDULER)],
    )
    .await?;
    Ok(tx)
}

/// Reserves up to `limit` due sources (manual request or schedule) for 15 minutes and
/// opens their run. Another instance skips the rows locked or leased here.
pub(crate) async fn claim(pool: &sqlx_postgres::PgPool, limit: i64) -> Result<Vec<Claimed>> {
    let mut tx = scheduler(pool).await?;
    let due = db::rows(
        &mut tx,
        "UPDATE inventory_sources s \
         SET lease_until=now()+interval '15 minutes',requested_at=NULL,requested_by=NULL \
         FROM (SELECT org_id,inventory_id,requested_at IS NOT NULL AS manual,\
         coalesce(requested_by,configured_by) AS actor FROM inventory_sources \
         WHERE (lease_until IS NULL OR lease_until<now()) \
         AND (requested_at IS NOT NULL OR (schedule<>'off' AND next_run_at<=now())) \
         ORDER BY coalesce(requested_at,next_run_at) \
         LIMIT $1 FOR UPDATE SKIP LOCKED) due \
         WHERE s.org_id=due.org_id AND s.inventory_id=due.inventory_id \
         RETURNING s.org_id AS org,s.inventory_id AS inventory,due.manual,due.actor",
        &[Param::Int(limit)],
    )
    .await?;
    let mut claimed = Vec::new();
    for row in due {
        let org = auth::uuid(&row["org"])?;
        let inventory = auth::uuid(&row["inventory"])?;
        let actor = auth::uuid(&row["actor"])?;
        let run = Uuid::new_v4();
        // A run left open by a stopped server is closed before the next one starts.
        db::execute(
            &mut tx,
            "UPDATE inventory_source_runs \
             SET status='failed',error='ODATA_INTERRUPTED',finished_at=clock_timestamp() \
             WHERE org_id=$1 AND inventory_id=$2 AND status='running'",
            &[id(org), id(inventory)],
        )
        .await?;
        db::execute(
            &mut tx,
            "INSERT INTO inventory_source_runs(org_id,inventory_id,id,trigger,status,\
             actor_id) \
             VALUES($1,$2,$3,$4,'running',$5)",
            &[
                id(org),
                id(inventory),
                id(run),
                text(if row["manual"] == true {
                    "manual"
                } else {
                    "schedule"
                }),
                id(actor),
            ],
        )
        .await?;
        claimed.push(Claimed {
            org,
            inventory,
            actor,
            run,
        });
    }
    tx.commit().await?;
    Ok(claimed)
}

/// Closes the run, releases the lease, sets the next scheduled run and keeps 20 runs.
pub(crate) async fn finish(
    pool: &sqlx_postgres::PgPool,
    claimed: &Claimed,
    outcome: &std::result::Result<Counts, Failure>,
) -> Result<()> {
    let mut tx = scheduler(pool).await?;
    let (status, counts, error, detail) = match outcome {
        Ok(c) => (
            "succeeded",
            [c.created as i64, c.updated as i64, c.missing as i64],
            None,
            None,
        ),
        Err(f) => (
            "failed",
            [0, 0, 0],
            Some(f.code.to_owned()),
            f.detail.clone(),
        ),
    };
    db::execute(
        &mut tx,
        "UPDATE inventory_source_runs \
         SET status=$4,created=$5,updated=$6,missing=$7,error=$8,error_detail=$9,\
         finished_at=clock_timestamp() \
         WHERE org_id=$1 AND inventory_id=$2 AND id=$3",
        &[
            id(claimed.org),
            id(claimed.inventory),
            id(claimed.run),
            text(status),
            Param::Int(counts[0]),
            Param::Int(counts[1]),
            Param::Int(counts[2]),
            Param::Text(error),
            Param::Text(detail),
        ],
    )
    .await?;
    db::execute(
        &mut tx,
        "UPDATE inventory_sources \
         SET lease_until=NULL,\
         next_run_at=now()+scalengi_source_interval(schedule,schedule_every) \
         WHERE org_id=$1 AND inventory_id=$2",
        &[id(claimed.org), id(claimed.inventory)],
    )
    .await?;
    db::execute(
        &mut tx,
        "DELETE FROM inventory_source_runs \
         WHERE org_id=$1 AND inventory_id=$2 AND id NOT IN (SELECT id \
         FROM inventory_source_runs WHERE org_id=$1 AND inventory_id=$2 \
         ORDER BY started_at DESC,id LIMIT 20)",
        &[id(claimed.org), id(claimed.inventory)],
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Failure audit, in the actor's scope when the actor is still a member.
pub(crate) async fn audit_failure(tx: &mut Tx, a: &Actor, inventory: Uuid) -> Result<()> {
    auth::audit(tx, a, "inventory.source.sync.failed", inventory).await
}

#[cfg(test)]
mod tests {
    use super::{attribute_key, attribute_type, convert, derive, suspicious_loss, v2_date};
    use crate::infrastructure::odata::{EntitySet, Property};
    use serde_json::{Value, json};
    use std::collections::HashSet;

    fn set(properties: &[(&str, &str)]) -> EntitySet {
        EntitySet {
            name: "Applications".into(),
            entity_type: "Fake.Application".into(),
            key: vec!["Code".into()],
            properties: properties
                .iter()
                .map(|(name, kind)| Property {
                    name: (*name).into(),
                    kind: (*kind).into(),
                    nullable: true,
                })
                .collect(),
        }
    }

    #[test]
    fn a_large_loss_waits_for_a_confirmation() {
        assert!(suspicious_loss(15, 30));
        assert!(suspicious_loss(3, 3));
        assert!(suspicious_loss(3, 14));
        assert!(!suspicious_loss(3, 15));
        assert!(!suspicious_loss(2, 3));
        assert!(!suspicious_loss(0, 0));
    }

    #[test]
    fn maps_feed_types_to_attribute_types() {
        assert_eq!(attribute_type("Edm.String"), Some("text"));
        assert_eq!(attribute_type("Edm.DateTimeOffset"), Some("text"));
        assert_eq!(attribute_type("Edm.Guid"), Some("text"));
        assert_eq!(attribute_type("Edm.Int64"), Some("number"));
        assert_eq!(attribute_type("Edm.Decimal"), Some("number"));
        assert_eq!(attribute_type("Edm.Boolean"), Some("boolean"));
        assert_eq!(attribute_type("Collection(Edm.String)"), None);
        assert_eq!(attribute_type("Fake.Address"), None);
        assert_eq!(attribute_type("Edm.Binary"), None);
    }

    #[test]
    fn makes_unique_attribute_keys() {
        let mut taken = HashSet::new();
        assert_eq!(attribute_key("Label", &taken), "Label");
        assert_eq!(attribute_key("_id", &taken), "p_id");
        assert_eq!(attribute_key("2024", &taken), "p2024");
        assert_eq!(attribute_key("constructor", &taken), "constructor_");
        taken.insert("Cost".to_owned());
        assert_eq!(attribute_key("Cost", &taken), "Cost_2");
        assert_eq!(attribute_key(&"x".repeat(90), &taken).len(), 60);
    }

    #[test]
    fn derives_the_structure_title_first_and_keeps_ids() -> Result<(), &'static str> {
        let feed = set(&[
            ("Code", "Edm.String"),
            ("Cost", "Edm.Decimal"),
            ("Name", "Edm.String"),
            ("Tags", "Collection(Edm.String)"),
            ("Active", "Edm.Boolean"),
        ]);
        let previous = vec![json!({"id": "7f1d2c4e-0000-4000-8000-000000000001", "key": "Cost"})];
        let (attributes, mapping) = derive(&feed, "Code", &previous).map_err(|f| f.code)?;
        let keys: Vec<&str> = attributes
            .iter()
            .filter_map(|a| a["key"].as_str())
            .collect();
        assert_eq!(keys, ["Name", "Code", "Cost", "Active"]);
        assert_eq!(attributes[1]["required"], true);
        assert_eq!(attributes[0]["required"], false);
        assert_eq!(attributes[2]["type"], "number");
        assert_eq!(attributes[2]["id"], "7f1d2c4e-0000-4000-8000-000000000001");
        assert_eq!(mapping[3].0, "Active");
        // A property literally named `title` names the objects.
        let titled = set(&[
            ("Code", "Edm.Int32"),
            ("Other", "Edm.String"),
            ("title", "Edm.String"),
        ]);
        let (attributes, _) = derive(&titled, "Code", &[]).map_err(|f| f.code)?;
        assert_eq!(attributes[0]["key"], "title");
        // Only the key: it names the objects too.
        let bare = set(&[("Code", "Edm.Int32")]);
        assert_eq!(derive(&bare, "Code", &[]).map_err(|f| f.code)?.0.len(), 1);
        // A missing or unsupported key fails with its own code.
        assert_eq!(
            derive(&bare, "Nope", &[]).err().map(|f| f.code),
            Some("ODATA_KEY_MISSING")
        );
        let complex = set(&[("Code", "Fake.Key"), ("Name", "Edm.String")]);
        assert_eq!(
            derive(&complex, "Code", &[]).err().map(|f| f.code),
            Some("ODATA_KEY_UNSUPPORTED")
        );
        Ok(())
    }

    #[test]
    fn converts_source_values_to_attribute_types() {
        assert_eq!(convert(&json!("abc"), "text"), Ok(json!("abc")));
        assert_eq!(convert(&json!(12.5), "text"), Ok(json!("12.5")));
        assert_eq!(convert(&json!(true), "long_text"), Ok(json!("true")));
        assert_eq!(
            convert(&json!("/Date(1700000000000)/"), "text"),
            Ok(json!("2023-11-14T22:13:20Z"))
        );
        assert_eq!(
            convert(&json!("2026-12-03"), "text"),
            Ok(json!("2026-12-03"))
        );
        assert_eq!(convert(&json!("42"), "number"), Ok(json!(42)));
        assert_eq!(convert(&json!(" 3.25 "), "number"), Ok(json!(3.25)));
        assert_eq!(
            convert(&json!("12,5"), "number"),
            Err("ODATA_VALUE_INVALID")
        );
        assert_eq!(convert(&json!("NaN"), "number"), Err("ODATA_VALUE_INVALID"));
        assert_eq!(convert(&json!(true), "number"), Ok(json!(1)));
        assert_eq!(convert(&json!("Oui"), "boolean"), Ok(json!(true)));
        assert_eq!(convert(&json!(0), "boolean"), Ok(json!(false)));
        assert_eq!(
            convert(&json!("peut-être"), "boolean"),
            Err("ODATA_VALUE_INVALID")
        );
        assert_eq!(convert(&Value::Null, "number"), Ok(Value::Null));
        assert_eq!(
            convert(&json!({"a": 1}), "text"),
            Err("ODATA_VALUE_UNSUPPORTED")
        );
        assert_eq!(
            convert(&json!("2026-01-01"), "number"),
            Err("ODATA_VALUE_INVALID")
        );
        let long = "é".repeat(20_010);
        assert_eq!(
            convert(&json!(long), "text").map(|v| v.as_str().map(|s| s.chars().count())),
            Ok(Some(20_000))
        );
    }

    #[test]
    fn normalizes_v2_dates() {
        assert_eq!(
            v2_date("/Date(0)/").as_deref(),
            Some("1970-01-01T00:00:00Z")
        );
        assert_eq!(
            v2_date("/Date(951782400000+0100)/").as_deref(),
            Some("2000-02-29T00:00:00Z")
        );
        assert_eq!(
            v2_date("/Date(-86400000)/").as_deref(),
            Some("1969-12-31T00:00:00Z")
        );
        assert_eq!(v2_date("2026-01-01"), None);
    }
}
