//! PostgreSQL-only tower-sessions adapter. Existing MessagePack Record encoding is preserved.
//! DDL belongs exclusively to operator migrations. Table/schema come from server composition.
use crate::postgres::{self as sqlx, PgPool};
use async_trait::async_trait;
use time::OffsetDateTime;
use tower_sessions::{
    ExpiredDeletion, SessionStore,
    session::{Id, Record},
    session_store,
};

#[derive(Clone, Debug)]
pub struct PostgresStore {
    pool: PgPool,
    table: String,
}
fn failure(_: impl std::fmt::Display) -> session_store::Error {
    // Storage failures must not leak connection URLs, session data or SQL bindings.
    session_store::Error::Backend("identity session storage unavailable".into())
}
impl PostgresStore {
    fn query(
        &self,
        prefix: &'static str,
        suffix: &'static str,
    ) -> sqlx::QueryBuilder<sqlx::Postgres> {
        // `table` is private: it is either the fixed public table or constructed by
        // with_schema_name after rejecting every non-identifier character below.
        // Session IDs, bytes and dates never enter SQL syntax; callers bind them.
        let mut query = sqlx::QueryBuilder::new(prefix);
        query.push(&self.table).push(suffix);
        query
    }
    pub fn new(pool: PgPool) -> Self {
        Self {
            pool,
            table: "\"public\".\"tower_sessions\"".into(),
        }
    }
    pub fn with_schema_name(mut self, schema: String) -> Result<Self, String> {
        if schema.is_empty()
            || !schema
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_')
            || schema.as_bytes()[0].is_ascii_digit()
        {
            return Err("invalid session schema".into());
        }
        self.table = format!("\"{schema}\".\"tower_sessions\"");
        Ok(self)
    }
}
#[async_trait]
impl SessionStore for PostgresStore {
    async fn create(&self, record: &mut Record) -> session_store::Result<()> {
        // Atomic INSERT avoids the previous SELECT/UPSERT collision race across instances.
        for _ in 0..8 {
            let data = rmp_serde::to_vec(record).map_err(failure)?;
            let inserted = self
                .query(
                    "INSERT INTO ",
                    "(id,data,expiry_date) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING",
                )
                .build()
                .bind(record.id.to_string())
                .bind(data)
                .bind(record.expiry_date)
                .execute(&self.pool)
                .await
                .map_err(failure)?;
            if inserted.rows_affected() == 1 {
                return Ok(());
            }
            record.id = Id::default();
        }
        Err(failure("session ID collision limit"))
    }
    /// Updates a session that is still stored, and never recreates one. A session closed
    /// from another browser (backlog #68) or removed at sign-out stays closed, even when a
    /// request it had in flight saves it afterwards: that browser is signed out at its next
    /// request. New sessions go through `create`.
    async fn save(&self, record: &Record) -> session_store::Result<()> {
        let data = rmp_serde::to_vec(record).map_err(failure)?;
        self.query("UPDATE ", " SET data=$2,expiry_date=$3 WHERE id=$1")
            .build()
            .bind(record.id.to_string())
            .bind(data)
            .bind(record.expiry_date)
            .execute(&self.pool)
            .await
            .map_err(failure)?;
        Ok(())
    }
    async fn load(&self, id: &Id) -> session_store::Result<Option<Record>> {
        let data: Option<Vec<u8>> = self
            .query("SELECT data FROM ", " WHERE id=$1 AND expiry_date>$2")
            .build_query_scalar::<Vec<u8>>()
            .bind(id.to_string())
            .bind(OffsetDateTime::now_utc())
            .fetch_optional(&self.pool)
            .await
            .map_err(failure)?;
        data.map(|bytes| rmp_serde::from_slice(&bytes).map_err(failure))
            .transpose()
    }
    async fn delete(&self, id: &Id) -> session_store::Result<()> {
        self.query("DELETE FROM ", " WHERE id=$1")
            .build()
            .bind(id.to_string())
            .execute(&self.pool)
            .await
            .map_err(failure)?;
        Ok(())
    }
}
#[async_trait]
impl ExpiredDeletion for PostgresStore {
    async fn delete_expired(&self) -> session_store::Result<()> {
        self.query("DELETE FROM ", " WHERE expiry_date<$1")
            .build()
            .bind(OffsetDateTime::now_utc())
            .execute(&self.pool)
            .await
            .map_err(failure)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "dedicated PostgreSQL fixture: scripts/test-identity.py"]
    async fn sessions_preserve_wire_format_collision_isolation_expiry_and_deletion() {
        let url = crate::db::test_database().await;
        let pool = crate::db::test_connect(&url).await.unwrap();
        let schema: String = sqlx::query_scalar("SELECT current_schema()")
            .fetch_one(&pool)
            .await
            .unwrap();
        let store = PostgresStore::new(pool.clone())
            .with_schema_name(schema)
            .unwrap();
        let mut first = Record {
            id: Id::default(),
            data: Default::default(),
            expiry_date: OffsetDateTime::now_utc() + time::Duration::hours(1),
        };
        first
            .data
            .insert("marker".into(), serde_json::json!("first"));
        store.create(&mut first).await.unwrap();
        // Insert the previous adapter's exact rmp_serde encoding directly and read it back.
        let legacy = Record {
            id: Id::default(),
            data: first.data.clone(),
            expiry_date: first.expiry_date,
        };
        store
            .query("INSERT INTO ", "(id,data,expiry_date) VALUES($1,$2,$3)")
            .build()
            .bind(legacy.id.to_string())
            .bind(rmp_serde::to_vec(&legacy).unwrap())
            .bind(legacy.expiry_date)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            store.load(&legacy.id).await.unwrap().unwrap().data,
            legacy.data
        );
        let mut second = first.clone();
        second
            .data
            .insert("marker".into(), serde_json::json!("second"));
        store.create(&mut second).await.unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(
            store.load(&first.id).await.unwrap().unwrap().data["marker"],
            "first"
        );
        assert_eq!(
            store.load(&second.id).await.unwrap().unwrap().data["marker"],
            "second"
        );
        second.expiry_date = OffsetDateTime::now_utc() - time::Duration::seconds(1);
        store.save(&second).await.unwrap();
        assert!(store.load(&second.id).await.unwrap().is_none());
        store.delete_expired().await.unwrap();
        assert_eq!(
            store
                .query("SELECT COUNT(*) FROM ", " WHERE id=$1")
                .build_query_scalar::<i64>()
                .bind(second.id.to_string())
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
        store.delete(&first.id).await.unwrap();
        assert!(store.load(&first.id).await.unwrap().is_none());
        // A request still in flight for a closed session saves it: it stays closed.
        first
            .data
            .insert("marker".into(), serde_json::json!("late"));
        store.save(&first).await.unwrap();
        assert!(store.load(&first.id).await.unwrap().is_none());
        assert!(
            PostgresStore::new(pool)
                .with_schema_name("public;DROP TABLE users".into())
                .is_err()
        );
    }
}
