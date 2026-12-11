-- Scalengi 1.1.0: named validation workflows per catalogue (ADR 0043, owner review).
--
-- A catalogue holds named workflows. One of them may be the catalogue's default; a
-- category may follow the default, use another workflow of the catalogue, or have none.
-- The reminder delay is removed: no reminder was ever sent.
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TABLE public.validation_workflows (
    org_id uuid NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    catalog_id uuid NOT NULL,
    name text NOT NULL,
    steps jsonb NOT NULL,
    author_can_validate boolean DEFAULT false NOT NULL,
    multi_step_validator boolean DEFAULT false NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    CONSTRAINT validation_workflows_pkey PRIMARY KEY (org_id, id),
    CONSTRAINT validation_workflows_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
    CONSTRAINT validation_workflows_steps_check CHECK (jsonb_typeof(steps) = 'array'::text AND jsonb_array_length(steps) BETWEEN 1 AND 3),
    CONSTRAINT validation_workflows_position_check CHECK ("position" BETWEEN 0 AND 1000),
    CONSTRAINT validation_workflows_org_id_catalog_id_fkey FOREIGN KEY (org_id, catalog_id) REFERENCES public.catalogs(org_id, id) ON DELETE CASCADE
);
CREATE INDEX validation_workflows_catalog_idx ON public.validation_workflows (org_id, catalog_id);
ALTER TABLE public.validation_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE ONLY public.validation_workflows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public.validation_workflows USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.validation_workflows TO scalengi_app;

ALTER TABLE public.catalog_validation ADD COLUMN default_workflow_id uuid;
-- No row for a category: it follows the catalogue. A row without a workflow: none.
ALTER TABLE public.category_validation ADD COLUMN workflow_id uuid;

-- The catalogue circuit becomes a workflow, named after its steps.
CREATE TEMP TABLE migrated_workflows ON COMMIT DROP AS
SELECT v.org_id, gen_random_uuid() AS id, v.catalog_id, v.enabled,
       left(coalesce((SELECT string_agg(btrim(s.step->>'name'), ' → ' ORDER BY s.n)
                       FROM jsonb_array_elements(v.steps) WITH ORDINALITY s(step, n)
                       WHERE btrim(coalesce(s.step->>'name', '')) <> ''), 'Validation'), 120) AS name,
       v.steps, v.author_can_validate, v.multi_step_validator
FROM public.catalog_validation v
WHERE jsonb_array_length(v.steps) BETWEEN 1 AND 3;
INSERT INTO public.validation_workflows(org_id, id, catalog_id, name, steps, author_can_validate, multi_step_validator, "position")
SELECT org_id, id, catalog_id, name, steps, author_can_validate, multi_step_validator, 0 FROM migrated_workflows;
UPDATE public.catalog_validation v SET default_workflow_id = m.id
FROM migrated_workflows m
WHERE m.org_id = v.org_id AND m.catalog_id = v.catalog_id AND m.enabled;

-- A category circuit becomes a workflow named after the category. It applied only
-- while the catalogue circuit was on: otherwise the category keeps following the
-- catalogue, which has none, and the workflow stays available.
CREATE TEMP TABLE migrated_categories ON COMMIT DROP AS
SELECT k.org_id, gen_random_uuid() AS id, c.catalog_id, k.category_id,
       left(c.name, 120) AS name, k.steps, k.author_can_validate, k.multi_step_validator,
       coalesce(cv.enabled, false) AS applied
FROM public.category_validation k
JOIN public.categories c ON c.org_id = k.org_id AND c.id = k.category_id
LEFT JOIN public.catalog_validation cv ON cv.org_id = k.org_id AND cv.catalog_id = c.catalog_id;
INSERT INTO public.validation_workflows(org_id, id, catalog_id, name, steps, author_can_validate, multi_step_validator, "position")
SELECT org_id, id, catalog_id, name, steps, author_can_validate, multi_step_validator,
       row_number() OVER (PARTITION BY org_id, catalog_id ORDER BY name)::int
FROM migrated_categories;
DELETE FROM public.category_validation k
USING migrated_categories m
WHERE m.org_id = k.org_id AND m.category_id = k.category_id AND NOT m.applied;
UPDATE public.category_validation k SET workflow_id = m.id
FROM migrated_categories m
WHERE m.org_id = k.org_id AND m.category_id = k.category_id;

-- The rules that read « under a validation circuit » follow the workflow that applies:
-- the category's choice when it has one, otherwise the catalogue's default.
CREATE OR REPLACE FUNCTION public.scalengi_can_read_process(organization uuid, process uuid, actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM processes p JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id JOIN memberships m ON m.org_id=p.org_id AND m.user_id=actor
 WHERE p.org_id=organization AND p.id=process AND (
 m.role IN ('owner','admin') OR c.owner_id=actor OR
 EXISTS(SELECT 1 FROM catalog_permissions cp WHERE cp.org_id=p.org_id AND cp.catalog_id=c.id AND (cp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cp.org_id AND rm.user_id=actor AND rm.role_id=cp.role_id))) OR
 EXISTS(SELECT 1 FROM process_permissions pp WHERE pp.org_id=p.org_id AND pp.process_id=p.id AND (pp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=pp.org_id AND rm.user_id=actor AND rm.role_id=pp.role_id))) OR
 (p.category_id IS NOT NULL AND EXISTS(SELECT 1 FROM category_permissions cg WHERE cg.org_id=p.org_id AND cg.category_id=p.category_id AND (cg.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cg.org_id AND rm.user_id=actor AND rm.role_id=cg.role_id))))
 ) AND (
 EXISTS(SELECT 1 FROM process_versions v WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='published') OR
 (p.status IN ('active','review') AND NOT coalesce((SELECT kv.workflow_id IS NOT NULL FROM category_validation kv WHERE kv.org_id=p.org_id AND kv.category_id=p.category_id),(SELECT cv.default_workflow_id IS NOT NULL FROM catalog_validation cv WHERE cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id),false)) OR
 (p.status='active' AND NOT EXISTS(SELECT 1 FROM modeling_documents d WHERE d.org_id=p.org_id AND d.id=p.id)) OR
 EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.stage,r.steps FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.steps->r.stage->'validators','[]'::jsonb)||coalesce(r.steps->r.stage->'backups','[]'::jsonb)) s
  WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='review' AND (
  (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
  (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=p.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))) OR
 scalengi_reads_draft(p.org_id,p.id,actor)
 )) $$;

CREATE OR REPLACE FUNCTION public.scalengi_shown_status(organization uuid, process uuid, actor uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN p.status='review'
  AND coalesce((SELECT kv.workflow_id IS NOT NULL FROM category_validation kv WHERE kv.org_id=p.org_id AND kv.category_id=p.category_id),(SELECT cv.default_workflow_id IS NOT NULL FROM catalog_validation cv WHERE cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id),false)
  AND EXISTS(SELECT 1 FROM process_versions v WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='published')
  AND NOT scalengi_reads_draft(p.org_id,p.id,actor)
  AND NOT scalengi_awaits_decision(p.org_id,p.id,actor)
 THEN 'active' ELSE p.status END FROM processes p WHERE p.org_id=organization AND p.id=process $$;

CREATE OR REPLACE FUNCTION public.scalengi_readable_processes(organization uuid, actor uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT p.id FROM processes p JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id JOIN memberships m ON m.org_id=p.org_id AND m.user_id=actor
 WHERE p.org_id=organization AND (
 m.role IN ('owner','admin') OR c.owner_id=actor OR
 EXISTS(SELECT 1 FROM catalog_permissions cp WHERE cp.org_id=p.org_id AND cp.catalog_id=c.id AND (cp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cp.org_id AND rm.user_id=actor AND rm.role_id=cp.role_id))) OR
 EXISTS(SELECT 1 FROM process_permissions pp WHERE pp.org_id=p.org_id AND pp.process_id=p.id AND (pp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=pp.org_id AND rm.user_id=actor AND rm.role_id=pp.role_id))) OR
 (p.category_id IS NOT NULL AND EXISTS(SELECT 1 FROM category_permissions cg WHERE cg.org_id=p.org_id AND cg.category_id=p.category_id AND (cg.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cg.org_id AND rm.user_id=actor AND rm.role_id=cg.role_id))))
 ) AND (
 EXISTS(SELECT 1 FROM process_versions v WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='published') OR
 (p.status IN ('active','review') AND NOT coalesce((SELECT kv.workflow_id IS NOT NULL FROM category_validation kv WHERE kv.org_id=p.org_id AND kv.category_id=p.category_id),(SELECT cv.default_workflow_id IS NOT NULL FROM catalog_validation cv WHERE cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id),false)) OR
 (p.status='active' AND NOT EXISTS(SELECT 1 FROM modeling_documents d WHERE d.org_id=p.org_id AND d.id=p.id)) OR
 EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.stage,r.steps FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.steps->r.stage->'validators','[]'::jsonb)||coalesce(r.steps->r.stage->'backups','[]'::jsonb)) s
  WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='review' AND (
  (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
  (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=p.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))) OR
 scalengi_reads_draft(p.org_id,p.id,actor)
 ) $$;

ALTER TABLE public.catalog_validation
    DROP CONSTRAINT catalog_validation_reminder_days_check,
    DROP CONSTRAINT catalog_validation_steps_check,
    DROP COLUMN enabled,
    DROP COLUMN steps,
    DROP COLUMN author_can_validate,
    DROP COLUMN multi_step_validator,
    DROP COLUMN reminder_days,
    ADD CONSTRAINT catalog_validation_default_workflow_fkey FOREIGN KEY (org_id, default_workflow_id) REFERENCES public.validation_workflows(org_id, id);
ALTER TABLE public.category_validation
    DROP CONSTRAINT category_validation_steps_check,
    DROP COLUMN steps,
    DROP COLUMN author_can_validate,
    DROP COLUMN multi_step_validator,
    ADD CONSTRAINT category_validation_workflow_fkey FOREIGN KEY (org_id, workflow_id) REFERENCES public.validation_workflows(org_id, id);

INSERT INTO public.schema_migrations(version) VALUES ('005');
COMMIT;
