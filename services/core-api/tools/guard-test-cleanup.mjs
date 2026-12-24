// Test database only. A recipe deletes the audit events of its organizations when it ends,
// while the Core of another recipe seals them: the two take the same rows in a different
// order and PostgreSQL stops one of them. A deletion now waits for the sealing, as the
// retention does (migration 024). The application itself may not delete an event.
import assert from "node:assert/strict";
import pg from "pg";
const url = process.env.TEST_ADMIN_DATABASE_URL;
assert.equal(new URL(url).hostname, "127.0.0.1");
assert.equal(
  new URL(url).port,
  "5458",
  "Only the disposable integration database is allowed",
);
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(`
  CREATE OR REPLACE FUNCTION public.test_wait_for_sealing() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO 'pg_catalog'
    AS $$ BEGIN PERFORM pg_advisory_xact_lock(1935897192); RETURN NULL; END $$;
  CREATE OR REPLACE TRIGGER test_wait_for_sealing BEFORE DELETE ON public.audit_events
    FOR EACH STATEMENT EXECUTE FUNCTION public.test_wait_for_sealing();`);
await client.end();
