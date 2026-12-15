//! PostgreSQL-only SQLx surface: no aggregate driver or optional MySQL/RSA dependency.
pub use sqlx_core::query_builder::QueryBuilder;
pub use sqlx_core::raw_sql::raw_sql;
pub use sqlx_core::{
    error::Error, from_row::FromRow, query::query, query_as::query_as, query_scalar::query_scalar,
    row::Row, transaction::Transaction,
};
pub use sqlx_postgres::{PgConnection, PgPool, PgPoolOptions, Postgres};
