pub use crate::context::Origin;
use crate::error::{Error, Result};
use serde_json::Value;
use sqlx_core::{query::Query, row::Row, transaction::Transaction};
use sqlx_core::{
    query_builder::QueryBuilder,
    sql_str::{SqlSafeStr, SqlStr},
};
pub use sqlx_postgres::PgPool;
use sqlx_postgres::{PgArguments, PgConnection, PgPoolOptions, Postgres};
use std::time::Duration;
use uuid::Uuid;
/// One use case, one transaction. While an administrator views as someone else (ADR 0054),
/// the transaction holds a temporary member that must never exist: `commit` then rolls back,
/// so no caller can keep it by mistake.
pub struct Tx {
    inner: Transaction<'static, Postgres>,
    viewing: bool,
}
impl Tx {
    pub async fn commit(self) -> std::result::Result<(), sqlx_core::error::Error> {
        if self.viewing {
            self.inner.rollback().await
        } else {
            self.inner.commit().await
        }
    }
    /// The answer is a preview for an administrator: read-only, on one snapshot.
    pub fn viewing(&self) -> bool {
        self.viewing
    }
}
impl From<Transaction<'static, Postgres>> for Tx {
    fn from(inner: Transaction<'static, Postgres>) -> Self {
        Self {
            inner,
            viewing: false,
        }
    }
}
impl std::ops::Deref for Tx {
    type Target = PgConnection;
    fn deref(&self) -> &PgConnection {
        &self.inner
    }
}
impl std::ops::DerefMut for Tx {
    fn deref_mut(&mut self) -> &mut PgConnection {
        &mut self.inner
    }
}

/// SQL syntax can only contain static fragments and parameter indices.
/// Request values belong in `Param`, never in this builder.
#[derive(Clone)]
pub struct Statement(Vec<SqlPart>);
#[derive(Clone)]
enum SqlPart {
    Static(&'static str),
    Index(usize),
}
impl Statement {
    pub fn new(sql: &'static str) -> Self {
        Self(vec![SqlPart::Static(sql)])
    }
    pub fn push(mut self, sql: &'static str) -> Self {
        self.0.push(SqlPart::Static(sql));
        self
    }
    pub fn number(mut self, index: usize) -> Self {
        self.0.push(SqlPart::Index(index));
        self
    }
    pub fn append(mut self, sql: &Self) -> Self {
        self.0.extend_from_slice(&sql.0);
        self
    }
}
impl SqlSafeStr for Statement {
    fn into_sql_str(self) -> SqlStr {
        let mut builder = QueryBuilder::<Postgres>::new("");
        for part in self.0 {
            match part {
                SqlPart::Static(sql) => {
                    builder.push(sql);
                }
                SqlPart::Index(index) => {
                    builder.push(index);
                }
            }
        }
        builder.into_sql()
    }
}
impl SqlSafeStr for &Statement {
    fn into_sql_str(self) -> SqlStr {
        self.clone().into_sql_str()
    }
}
#[derive(Clone)]
pub enum Param {
    Text(Option<String>),
    Id(Option<Uuid>),
    Json(Value),
    NullJson,
    Int(i64),
    Bool(bool),
    Ids(Vec<Uuid>),
    Texts(Vec<String>),
}
pub fn text(v: impl Into<String>) -> Param {
    Param::Text(Some(v.into()))
}
pub fn nullable(v: &Value) -> Param {
    Param::Text(v.as_str().map(str::to_owned))
}
pub fn id(v: Uuid) -> Param {
    Param::Id(Some(v))
}
pub fn optional_id(v: &Value) -> Result<Param> {
    Ok(Param::Id(
        v.as_str()
            .map(Uuid::parse_str)
            .transpose()
            .map_err(|_| Error::invalid())?,
    ))
}
pub fn json(v: &Value) -> Param {
    Param::Json(v.clone())
}
fn bind<'a>(
    mut q: Query<'a, Postgres, PgArguments>,
    params: &[Param],
) -> Query<'a, Postgres, PgArguments> {
    for p in params {
        q = match p {
            Param::Text(v) => q.bind(v.clone()),
            Param::Id(v) => q.bind(*v),
            Param::Json(v) => q.bind(sqlx_core::types::Json(v.clone())),
            Param::NullJson => q.bind(None::<sqlx_core::types::Json<Value>>),
            Param::Int(v) => q.bind(*v),
            Param::Bool(v) => q.bind(*v),
            Param::Ids(v) => q.bind(v.clone()),
            Param::Texts(v) => q.bind(v.clone()),
        };
    }
    q
}
pub async fn rows(tx: &mut Tx, statement: impl SqlSafeStr, params: &[Param]) -> Result<Vec<Value>> {
    // Keep SQLx's checked statement boundary. Only the fixed projection is added here;
    // request values are passed exclusively through the typed bind parameters below.
    let statement = statement.into_sql_str();
    let mut wrapped = QueryBuilder::<Postgres>::new("WITH r AS (");
    wrapped
        .push(statement.as_str())
        .push(") SELECT to_jsonb(r) AS payload FROM r");
    bind(wrapped.build(), params)
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .map(|r| crate::protocol::normalize(&r.get::<Value, _>("payload")))
        .collect::<Result<Vec<_>>>()
}
pub async fn one(tx: &mut Tx, statement: impl SqlSafeStr, params: &[Param]) -> Result<Value> {
    Error::found(rows(tx, statement, params).await?.into_iter().next())
}
pub async fn execute(tx: &mut Tx, statement: impl SqlSafeStr, params: &[Param]) -> Result<u64> {
    Ok(bind(sqlx_core::query::query(statement), params)
        .execute(&mut **tx)
        .await?
        .rows_affected())
}
pub async fn connect(url: &str) -> Result<PgPool> {
    Ok(PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(3))
        .idle_timeout(Duration::from_secs(10))
        .after_connect(|c, _| {
            Box::pin(async move {
                // The row policies make PostgreSQL overestimate short statements and compile
                // them first, which takes longer than running them: seconds on many links.
                sqlx_core::query::query(
                    "SELECT set_config('statement_timeout','5s',false),\
                     set_config('jit','off',false),\
                     set_config('idle_in_transaction_session_timeout','10s',false)",
                )
                .execute(c)
                .await?;
                Ok(())
            })
        })
        .connect(url)
        .await?)
}
/// Tables owned by the Core; installed extensions declare theirs in their manifest.
const CORE_TABLES: &[&str] = &[
    "accounts",
    "organizations",
    "memberships",
    "access_roles",
    "access_role_permissions",
    "catalogs",
    "catalog_inventory_scopes",
    "processes",
    "modeling_documents",
    "modeling_elements",
    "modeling_commits",
    "modeling_sessions",
    "modeling_locks",
    "process_permissions",
    "category_permissions",
    "process_imports",
    "process_versions",
    "process_version_events",
    "modeling_responsibility_heads",
    "modeling_responsibilities",
    "modeling_link_heads",
    "modeling_process_links",
    "process_version_restores",
    "catalog_validation",
    "category_validation",
    "validation_workflows",
    "process_reviews",
    "process_review_decisions",
    "process_public_shares",
    "inventory_definitions",
    "inventory_objects",
    "inventory_relation_types",
    "inventory_relations",
    "saved_reports",
    "inventory_list_views",
    "inventory_layers",
    "inventory_permissions",
    "feedback_threads",
    "feedback_messages",
    "feedback_votes",
    "feedback_requests",
    "extension_events",
    "odata_feed_tokens",
    "audit_events",
    "audit_seals",
    "audit_chains",
];
pub async fn ready(
    pool: &PgPool,
    extension_tables: &[String],
    extension_versions: &[(String, String)],
) -> Result<()> {
    ready_as(pool, "scalengi_app", extension_tables, extension_versions).await
}
/// `role`: the only principal this process may run under. It must neither own the tables
/// it reads nor escape row policies.
pub async fn ready_as(
    pool: &PgPool,
    role: &str,
    extension_tables: &[String],
    extension_versions: &[(String, String)],
) -> Result<()> {
    for (extension, version) in extension_versions {
        let applied: i64 = sqlx_core::query_scalar::query_scalar(
            "SELECT count(*) FROM extension_migrations WHERE extension=$1 AND version=$2",
        )
        .bind(extension)
        .bind(version)
        .fetch_one(pool)
        .await?;
        if applied != 1 {
            return Err(Error::new(503, "UNSAFE_DATABASE_CONFIGURATION"));
        }
    }
    let manifest: Value = serde_json::from_str(include_str!("../../../../db/manifest.json"))?;
    let versions: Vec<String> = manifest["migrations"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .map(|m| {
            m["version"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(Error::internal)
        })
        .collect::<Result<_>>()?;
    let count: i64 = sqlx_core::query_scalar::query_scalar(
        "SELECT count(*) FROM schema_migrations WHERE version = ANY($1)",
    )
    .bind(&versions)
    .fetch_one(pool)
    .await?;
    let owned: Vec<String> = CORE_TABLES
        .iter()
        .map(|table| (*table).to_owned())
        .chain(extension_tables.iter().cloned())
        .collect();
    let safe: bool = sqlx_core::query_scalar::query_scalar(
        "SELECT current_user=$2 AND NOT rolsuper AND NOT rolbypassrls \
         AND NOT EXISTS(SELECT 1 FROM pg_class c \
         WHERE c.relowner=r.oid AND c.relname=ANY($1)) \
         FROM pg_roles r \
         WHERE rolname=current_user",
    )
    .bind(&owned)
    .bind(role)
    .fetch_one(pool)
    .await?;
    if count != versions.len() as i64 || !safe {
        return Err(Error::new(503, "UNSAFE_DATABASE_CONFIGURATION"));
    }
    Ok(())
}
tokio::task_local! {
    /// Set by the HTTP adapter around one use case; absent in background tasks.
    pub static ORIGIN: Origin;
}
pub async fn begin(pool: &PgPool, user: Uuid, org: Option<Uuid>) -> Result<Tx> {
    scope(pool.begin().await?.into(), user, org).await
}
/// A transaction whose `commit` rolls back. One snapshot serves the whole answer, so its
/// reads agree with each other without the row locks a read-only transaction refuses.
pub async fn begin_viewing(pool: &PgPool, user: Uuid, org: Uuid) -> Result<Tx> {
    let inner = pool
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ")
        .await?;
    let tx = Tx {
        inner,
        viewing: true,
    };
    scope(tx, user, Some(org)).await
}
async fn scope(mut tx: Tx, user: Uuid, org: Option<Uuid>) -> Result<Tx> {
    let origin = ORIGIN.try_with(Clone::clone).unwrap_or_default();
    // Transaction-local: a pooled connection never carries them to another request.
    sqlx_core::query::query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.org_id',$2,true),\
         set_config('app.request_id',$3,true),set_config('app.client_address',$4,true),\
         set_config('app.user_agent',$5,true),set_config('app.request_method',$6,true),\
         set_config('app.request_route',$7,true)",
    )
    .bind(user.to_string())
    .bind(org.map(|o| o.to_string()).unwrap_or_default())
    .bind(origin.request_id)
    .bind(origin.client_address)
    .bind(origin.user_agent)
    .bind(origin.method)
    .bind(origin.route)
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}
