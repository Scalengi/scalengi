-- Scalengi 1.1.0: whoever changed the meaning of a proposal during its round does not
-- validate it (ADR 0043). The server already refuses it; the list of diagrams awaiting a
-- decision now leaves them out too, so it never offers a decision that would be refused.
--
-- 003 closed the open 1.0 reviews below the last state version. A copy already at
-- the last one cannot take another event: it goes back to the draft without one, so no
-- stale 1.0 round passes for the current approval.
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE OR REPLACE FUNCTION public.scalengi_awaits_decision(organization uuid, process uuid, actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.round,r.stage,r.steps,r.submitted_by,r.contributors,r.author_can_validate,r.multi_step_validator FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  WHERE v.org_id=organization AND v.process_id=process AND v.status='review'
  AND jsonb_typeof(r.steps)='array' AND jsonb_array_length(r.steps)>r.stage
  AND (r.author_can_validate OR (v.created_by<>actor AND r.submitted_by<>actor AND NOT (actor = ANY(r.contributors))))
  AND (r.multi_step_validator OR NOT EXISTS(SELECT 1 FROM process_review_decisions d WHERE d.org_id=v.org_id AND d.process_id=v.process_id AND d.version_id=v.id AND d.round=r.round AND d.actor_id=actor))
  AND (
   EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(r.steps->r.stage->'validators','[]'::jsonb)) s WHERE
    (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
    (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=v.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))
   OR (
    EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(r.steps->r.stage->'backups','[]'::jsonb)) s WHERE
     (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
     (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=v.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(r.steps->r.stage->'validators','[]'::jsonb)) s WHERE
     (s->>'subjectType'='user' AND EXISTS(SELECT 1 FROM memberships m WHERE m.org_id=v.org_id AND m.user_id::text=s->>'subjectId' AND m.deactivated_at IS NULL)) OR
     (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm JOIN memberships m ON m.org_id=rm.org_id AND m.user_id=rm.user_id WHERE rm.org_id=v.org_id AND rm.role_id::text=s->>'subjectId' AND m.deactivated_at IS NULL)))
   )
  )) $$;

UPDATE public.process_versions
   SET status = 'draft', updated_at = now()
 WHERE status IN ('review', 'approved') AND state_version >= 200;

UPDATE public.processes p
   SET status = CASE WHEN EXISTS(SELECT 1 FROM public.process_versions v
                                  WHERE v.org_id = p.org_id AND v.process_id = p.id
                                    AND v.status = 'published')
                     THEN 'active' ELSE 'draft' END
 WHERE p.status = 'review'
   AND NOT EXISTS(SELECT 1 FROM public.process_versions v
                   WHERE v.org_id = p.org_id AND v.process_id = p.id AND v.status = 'review');

INSERT INTO public.schema_migrations(version) VALUES ('008');
COMMIT;
