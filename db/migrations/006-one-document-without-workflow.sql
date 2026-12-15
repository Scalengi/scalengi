-- Scalengi 1.1.0: without an approval workflow, reading and writing share one document
-- (ADR 0043, owner review of 11 December 2026). A reader sees the published name and
-- description only under a workflow; otherwise the current ones.
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE OR REPLACE FUNCTION public.scalengi_reader_text(organization uuid, process uuid, actor uuid, field text, current text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN scalengi_reads_draft(organization,process,actor)
  OR NOT coalesce((SELECT kv.workflow_id IS NOT NULL FROM processes p JOIN category_validation kv ON kv.org_id=p.org_id AND kv.category_id=p.category_id WHERE p.org_id=organization AND p.id=process),
   (SELECT cv.default_workflow_id IS NOT NULL FROM processes p JOIN catalog_validation cv ON cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id WHERE p.org_id=organization AND p.id=process),false)
 THEN current
 ELSE coalesce((SELECT v.metadata->>field FROM process_versions v WHERE v.org_id=organization AND v.process_id=process AND v.status='published'),current) END $$;

INSERT INTO public.schema_migrations(version) VALUES ('006');
COMMIT;
