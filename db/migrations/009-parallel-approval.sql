-- Scalengi 1.1.0: approval steps one after another or all at once (ADR 0044).
-- A workflow may open all its steps at the same time: each step is decided by its own
-- validators in any order, and the last approval publishes. A review round keeps the
-- choice it was submitted with. In parallel, the validators of every step not yet
-- approved read the proposal and see it among the diagrams awaiting their decision.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.validation_workflows ADD COLUMN parallel boolean NOT NULL DEFAULT false;
ALTER TABLE public.process_reviews ADD COLUMN parallel boolean NOT NULL DEFAULT false;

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
  CROSS JOIN LATERAL (SELECT r.stage,r.steps,r.parallel FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.steps)='array' THEN r.steps ELSE '[]'::jsonb END) WITH ORDINALITY st(step,n)
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(st.step->'validators','[]'::jsonb)||coalesce(st.step->'backups','[]'::jsonb)) s
  WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='review' AND (r.parallel OR st.n-1=r.stage) AND (
  (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
  (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=p.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))) OR
 scalengi_reads_draft(p.org_id,p.id,actor)
 )) $$;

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
  CROSS JOIN LATERAL (SELECT r.stage,r.steps,r.parallel FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.steps)='array' THEN r.steps ELSE '[]'::jsonb END) WITH ORDINALITY st(step,n)
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(st.step->'validators','[]'::jsonb)||coalesce(st.step->'backups','[]'::jsonb)) s
  WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='review' AND (r.parallel OR st.n-1=r.stage) AND (
  (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
  (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=p.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))) OR
 scalengi_reads_draft(p.org_id,p.id,actor)
 ) $$;

CREATE OR REPLACE FUNCTION public.scalengi_awaits_decision(organization uuid, process uuid, actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.round,r.stage,r.steps,r.submitted_by,r.contributors,r.author_can_validate,r.multi_step_validator,r.parallel FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.steps)='array' THEN r.steps ELSE '[]'::jsonb END) WITH ORDINALITY st(step,n)
  WHERE v.org_id=organization AND v.process_id=process AND v.status='review'
  AND jsonb_array_length(r.steps)>r.stage
  AND CASE WHEN r.parallel THEN NOT EXISTS(SELECT 1 FROM process_review_decisions od WHERE od.org_id=v.org_id AND od.process_id=v.process_id AND od.version_id=v.id AND od.round=r.round AND od.stage=st.n-1 AND od.action='approve') ELSE st.n-1=r.stage END
  AND (r.author_can_validate OR (v.created_by<>actor AND r.submitted_by<>actor AND NOT (actor = ANY(r.contributors))))
  AND (r.multi_step_validator OR NOT EXISTS(SELECT 1 FROM process_review_decisions d WHERE d.org_id=v.org_id AND d.process_id=v.process_id AND d.version_id=v.id AND d.round=r.round AND d.actor_id=actor))
  AND (
   EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(st.step->'validators','[]'::jsonb)) s WHERE
    (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
    (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=v.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))
   OR (
    EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(st.step->'backups','[]'::jsonb)) s WHERE
     (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
     (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=v.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(st.step->'validators','[]'::jsonb)) s WHERE
     (s->>'subjectType'='user' AND EXISTS(SELECT 1 FROM memberships m WHERE m.org_id=v.org_id AND m.user_id::text=s->>'subjectId' AND m.deactivated_at IS NULL)) OR
     (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm JOIN memberships m ON m.org_id=rm.org_id AND m.user_id=rm.user_id WHERE rm.org_id=v.org_id AND rm.role_id::text=s->>'subjectId' AND m.deactivated_at IS NULL)))
   )
  )) $$;

INSERT INTO public.schema_migrations(version) VALUES ('009');
COMMIT;
