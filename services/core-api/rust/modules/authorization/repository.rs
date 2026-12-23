use crate::context::Session;
use crate::domain::translations::Content;
use crate::{
    error::{Error, Result},
    infrastructure::database::{self, Param, Tx, id, text},
};
use serde_json::Value;
use uuid::Uuid;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Owner,
    Admin,
    Member,
}
/// Permissions granted by the access role (ADR 0032); empty for the system administrator,
/// who holds every permission implicitly.
#[derive(Clone, Debug, Default)]
pub struct Permissions(std::collections::BTreeSet<String>);
impl Permissions {
    pub fn of<I: IntoIterator<Item = String>>(keys: I) -> Self {
        Self(keys.into_iter().collect())
    }
}
/// Core permissions; `corePermissions` in `@scalengi/contracts` (a test keeps both equal).
pub const CORE_PERMISSIONS: &[&str] = &[
    "process.read",
    "process.edit",
    "process.export",
    "process.share",
    "process.versions",
    "process.comment",
    "catalog.create_process",
    "catalog.configure",
    "catalog.create",
    "catalog.import",
    "inventory.read",
    "inventory.browse",
    "inventory.edit",
    "inventory.configure",
    "org.settings",
    "metamodel.manage",
    "odata.manage",
    "members.manage",
    "roles.manage",
    "functions.manage",
    "audit.read",
    "auth.manage",
    "updates.read",
];
#[derive(Clone, Debug)]
pub struct Actor {
    pub user: Uuid,
    pub org: Uuid,
    /// Governance level: owner and admin hold the system administrator role.
    pub role: Role,
    pub permissions: Permissions,
    /// Texts in several languages, when the organization turned them on (ADR 0057).
    pub content: Option<Content>,
}
impl Actor {
    /// The system administrator may do everything; any other role only what it grants.
    /// Resource rights (catalog/process grants and ownership) still apply on top.
    pub fn can(&self, permission: &str) -> bool {
        self.role != Role::Member || self.permissions.0.contains(permission)
    }
    pub fn require(&self, permission: &str) -> Result<()> {
        if self.can(permission) {
            Ok(())
        } else {
            Err(Error::new(403, "FORBIDDEN"))
        }
    }
    pub fn admin(&self) -> Result<()> {
        if self.role == Role::Member {
            return Err(Error::new(403, "FORBIDDEN"));
        }
        Ok(())
    }
    pub fn owner(&self) -> Result<()> {
        if self.role != Role::Owner {
            return Err(Error::new(403, "FORBIDDEN"));
        }
        Ok(())
    }
}
pub(crate) async fn scoped(
    pool: &sqlx_postgres::PgPool,
    session: &Session,
    org: Uuid,
    write: bool,
) -> Result<(Tx, Actor)> {
    if let Some(choice) = crate::context::viewing_as() {
        if write {
            return Err(Error::new(403, "VIEW_AS_READ_ONLY"));
        }
        return super::view_as::scoped(pool, session.user.id, org, choice).await;
    }
    scoped_user(pool, session.user.id, org, write).await
}
/// Same scope and membership check for a caller identified by a verified user id.
pub(crate) async fn scoped_user(
    pool: &sqlx_postgres::PgPool,
    user: Uuid,
    org: Uuid,
    write: bool,
) -> Result<(Tx, Actor)> {
    let mut tx = database::begin(pool, user, Some(org)).await?;
    // Preserve revocation lock ordering before any attempt to optimize contention.
    let statement = if write {
        "SELECT id FROM organizations WHERE id=$1 FOR UPDATE"
    } else {
        "SELECT id FROM organizations WHERE id=$1 FOR SHARE"
    };
    database::one(&mut tx, statement, &[id(org)]).await?;
    let actor = member(&mut tx, user, org).await?;
    Ok((tx, actor))
}
/// Membership and row scope without the organization lock. Only for an extension point
/// answered while the Core use case that calls it already holds that lock: taking it again
/// from another connection would wait on the caller.
pub(crate) async fn nested_user(
    pool: &sqlx_postgres::PgPool,
    user: Uuid,
    org: Uuid,
) -> Result<(Tx, Actor)> {
    let mut tx = database::begin(pool, user, Some(org)).await?;
    let actor = member(&mut tx, user, org).await?;
    Ok((tx, actor))
}
/// Re-read membership inside an already scoped transaction, including new-organisation setup.
pub(crate) async fn current_actor(tx: &mut Tx, session: &Session, org: Uuid) -> Result<Actor> {
    member(tx, session.user.id, org).await
}
pub(crate) async fn member(tx: &mut Tx, user: Uuid, org: Uuid) -> Result<Actor> {
    // The function only answers for the transaction's own account and organization.
    let row = database::rows(
        tx,
        "SELECT x.governance,x.permissions,\
         CASE WHEN o.content_translations_enabled THEN to_jsonb(o.content_locales) END \
         AS languages \
         FROM scalengi_actor_access() x \
         LEFT JOIN organizations o ON o.id=$2 \
         WHERE nullif(current_setting('app.user_id',true),'')::uuid=$1 \
         AND nullif(current_setting('app.org_id',true),'')::uuid=$2",
        &[id(user), id(org)],
    )
    .await?;
    let Some(row) = row.first() else {
        return Err(Error::new(403, "FORBIDDEN"));
    };
    let role = match row["governance"].as_str() {
        Some("owner") => Role::Owner,
        Some("admin") => Role::Admin,
        Some("member") => Role::Member,
        _ => return Err(Error::new(403, "FORBIDDEN")),
    };
    let permissions = Permissions::of(
        row["permissions"]
            .as_array()
            .ok_or_else(Error::internal)?
            .iter()
            .filter_map(|key| key.as_str().map(str::to_owned)),
    );
    let content = content(tx, &row["languages"]).await?;
    Ok(Actor {
        user,
        org,
        role,
        permissions,
        content,
    })
}
/// What the option of the organization and the request say about languages. The SQL
/// functions of migration 022 read the same answer from the transaction.
async fn content(tx: &mut Tx, languages: &Value) -> Result<Option<Content>> {
    let Some(languages) = languages.as_array() else {
        return Ok(None);
    };
    let languages: Vec<String> = languages
        .iter()
        .filter_map(|locale| locale.as_str().map(str::to_owned))
        .collect();
    let locale = database::ORIGIN
        .try_with(|origin| origin.content_locale.clone())
        .unwrap_or_default()
        .filter(|locale| languages.contains(locale));
    database::execute(
        tx,
        "SELECT set_config('app.content_locales',$1,true),\
         set_config('app.content_locale',$2,true)",
        &[
            text(languages.join(",")),
            text(locale.clone().unwrap_or_default()),
        ],
    )
    .await?;
    Ok(Some(Content { languages, locale }))
}
/// One event of the audit trail, written in the transaction of the change it describes.
/// Actor and resource are named as they are now; the origin of the request comes from the
/// transaction settings.
pub async fn audit(tx: &mut Tx, a: &Actor, action: &str, resource: Uuid) -> Result<()> {
    audit_detail(tx, a, action, resource, None, Value::Null).await
}
/// Same, with what changed. `name` names a resource that can no longer be read (a
/// deletion); `details` is a flat object of short values, never a secret.
pub async fn audit_detail(
    tx: &mut Tx,
    a: &Actor,
    action: &str,
    resource: Uuid,
    name: Option<&str>,
    details: Value,
) -> Result<()> {
    let details = match details {
        Value::Object(map) if !map.is_empty() => Param::Json(Value::Object(map)),
        _ => Param::NullJson,
    };
    // Marks the transaction as audited, for the guard of the write operations.
    database::execute(tx, "SELECT set_config('scalengi.audited','on',true)", &[]).await?;
    database::execute(
        tx,
        "INSERT INTO audit_events(org_id,actor_id,action,resource_id,actor_name,\
         actor_email,resource_name,details) \
         SELECT $1,$2,$3,$4,(SELECT u.name FROM accounts u WHERE u.id=$2),\
         (SELECT u.email FROM accounts u WHERE u.id=$2),\
         coalesce($5,audit_resource_name($1,$4)),$6 \
         WHERE current_setting('scalengi.audit_quiet',true) IS DISTINCT FROM 'on'",
        &[
            id(a.org),
            id(a.user),
            text(action),
            id(resource),
            Param::Text(name.map(str::to_owned)),
            details,
        ],
    )
    .await?;
    Ok(())
}
/// Says that the change asked for left the stored data as it was: the transaction writes no
/// event, on purpose (see `unaudited`).
pub async fn audit_unchanged(tx: &mut Tx) -> Result<()> {
    database::execute(
        tx,
        "SELECT set_config('scalengi.audited','unchanged',true)",
        &[],
    )
    .await?;
    Ok(())
}
/// Whether a transaction wrote, or locked rows to write, without writing an audit event
/// or saying that nothing changed. A transaction that did neither has no id yet.
pub async fn unaudited(tx: &mut Tx) -> Result<bool> {
    let row = database::one(
        tx,
        "SELECT pg_current_xact_id_if_assigned() IS NOT NULL \
         AND coalesce(current_setting('scalengi.audited',true),'')='' AS missing",
        &[],
    )
    .await?;
    Ok(row["missing"] == true)
}
/// What a list gained and lost, as two short
/// values of the details (`<key>Added`, `<key>Removed`), names joined by commas and
/// sorted. Nothing is written for a side that did not change.
pub fn audit_list_changes(details: &mut Value, key: &str, before: &[String], after: &[String]) {
    let joined = |from: &[String], to: &[String]| {
        let mut names: Vec<&str> = to
            .iter()
            .filter(|name| !from.contains(name))
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        names.dedup();
        names.join(", ")
    };
    for (suffix, value) in [
        ("Added", joined(before, after)),
        ("Removed", joined(after, before)),
    ] {
        if !value.is_empty() {
            details[format!("{key}{suffix}")] = Value::String(value.chars().take(4000).collect());
        }
    }
}
/// The fields whose value changed, as
/// `<field>Before` and `<field>After`. Values are short scalars; anything else is left out.
pub fn audit_field_changes(details: &mut Value, fields: &[&str], before: &Value, after: &Value) {
    for field in fields {
        let (old, new) = (&before[*field], &after[*field]);
        let scalar = |v: &Value| v.is_null() || v.is_string() || v.is_number() || v.is_boolean();
        if old != new && scalar(old) && scalar(new) {
            details[format!("{field}Before")] = old.clone();
            details[format!("{field}After")] = new.clone();
        }
    }
}
/// While the demonstration is installed, its commands write no
/// event; one `organization.demo.installed` sums them up.
pub async fn audit_quiet(tx: &mut Tx, quiet: bool) -> Result<()> {
    database::execute(
        tx,
        "SELECT set_config('scalengi.audit_quiet',$1,true)",
        &[text(if quiet { "on" } else { "off" })],
    )
    .await?;
    Ok(())
}
/// Name of a member, function or other resource for the details of an event; null when
/// it has none the actor may read.
pub async fn audit_name(tx: &mut Tx, a: &Actor, resource: &Value) -> Result<Value> {
    let Some(resource) = resource.as_str().and_then(|v| Uuid::parse_str(v).ok()) else {
        return Ok(Value::Null);
    };
    Ok(database::one(
        tx,
        "SELECT audit_resource_name($1,$2) AS name",
        &[id(a.org), id(resource)],
    )
    .await?["name"]
        .clone())
}
pub(crate) async fn capacity(
    tx: &mut Tx,
    a: &Actor,
    table: &str,
    limit: i64,
    catalog: Option<Uuid>,
) -> Result<()> {
    // All identifiers come from a closed server-owned set, never from the request.
    let table = match table {
        "memberships" => "memberships",
        "business_roles" => "business_roles",
        "access_roles" => "access_roles",
        "catalogs" => "catalogs",
        "categories" => "categories",
        "processes" => "processes",
        _ => return Err(Error::internal()),
    };
    let mut params = vec![id(a.org)];
    let condition = if let Some(c) = catalog {
        params.push(id(c));
        " AND catalog_id=$2"
    } else {
        ""
    };
    let row = database::one(
        tx,
        database::Statement::new("")
            .push("SELECT count(*)::bigint AS count FROM ")
            .push(table)
            .push(" WHERE org_id=$1")
            .push(condition),
        &params,
    )
    .await?;
    if row["count"].as_i64().unwrap_or(limit) >= limit {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    Ok(())
}
pub fn uuid(v: &serde_json::Value) -> Result<Uuid> {
    Uuid::parse_str(v.as_str().ok_or_else(Error::invalid)?).map_err(|_| Error::invalid())
}
pub(crate) fn ids(v: &serde_json::Value) -> Result<Param> {
    Ok(Param::Ids(
        v.as_array()
            .ok_or_else(Error::invalid)?
            .iter()
            .map(uuid)
            .collect::<Result<Vec<_>>>()?,
    ))
}
