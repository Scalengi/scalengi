import { readFile } from "node:fs/promises";
import pg from "pg";
import type { PoolClient } from "pg";
export type Sql = PoolClient;
export type Database = ReturnType<typeof createDatabase>;
export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
    statement_timeout: 5000,
  });
  pool.on("error", () => {
    console.error("Database idle connection failed");
  });
  return {
    async ready() {
      const manifest = JSON.parse(
        await readFile(
          new URL("../../../../db/manifest.json", import.meta.url),
          "utf8",
        ),
      ) as { migrations: { version: string }[] };
      const versions = manifest.migrations.map((m) => m.version);
      const result = await pool.query(
        "SELECT version FROM schema_migrations WHERE version=ANY($1)",
        [versions],
      );
      if (result.rowCount !== versions.length)
        throw new Error("Database migrations missing");
      const role = await pool.query(
        "SELECT current_user AS name,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      const ownership = await pool.query(
        "SELECT count(*)::int AS count FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE r.rolname=current_user AND c.relname=ANY($1::text[])",
        [
          [
            "accounts",
            "organizations",
            "memberships",
            "catalogs",
            "processes",
            "modeling_documents",
            "modeling_elements",
            "modeling_commits",
            "modeling_sessions",
            "modeling_locks",
            "process_permissions",
            "process_imports",
            "process_versions",
            "process_version_events",
            "modeling_responsibility_heads",
            "modeling_responsibilities",
            "modeling_link_heads",
            "modeling_process_links",
            "process_version_restores",
            "category_validation",
            "catalog_validation",
            "validation_workflows",
            "process_reviews",
            "process_review_decisions",
            "process_public_shares",
            "inventory_definitions",
            "inventory_objects",
            "inventory_relation_types",
            "inventory_relations",
            "inventory_list_views",
            "inventory_layers",
            "saved_reports",
            "variable_definitions",
            "variable_current",
            "telemetry_history_heads",
            "telemetry_archive_sink",
            "telemetry_archive_progress",
            "telemetry_archive_erasures",
            "variable_definition_history",
            "variable_observations",
            "variable_binding_history",
            "variable_element_bindings",
            "variable_inventory_bindings",
            "telemetry_ingestion_keys",
            "telemetry_ingestion_scopes",
            "telemetry_ingestion_key_usage",
            "telemetry_ingestion_usage",
            "telemetry_ingestion_receipts",
            "case_models",
            "business_cases",
            "case_events",
            "feedback_threads",
            "feedback_messages",
            "feedback_votes",
            "feedback_requests",
          ],
        ],
      );
      if (ownership.rows[0].count !== 0)
        throw new Error("Runtime role must not own tables");
      if (
        role.rows[0]?.name !== "scalengi_app" ||
        role.rows[0].rolsuper ||
        role.rows[0].rolbypassrls
      )
        throw new Error("Unsafe runtime database role");
    },
    close: () => pool.end(),
    async transaction<T>(
      userId: string,
      orgId: string | null,
      action: (sql: Sql) => Promise<T>,
    ): Promise<T> {
      const sql = await pool.connect();
      try {
        await sql.query("BEGIN");
        await sql.query(
          "SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)",
          [userId, orgId ?? ""],
        );
        const result = await action(sql);
        await sql.query("COMMIT");
        return result;
      } catch (error) {
        await sql.query("ROLLBACK");
        throw error;
      } finally {
        sql.release();
      }
    },
  };
}
