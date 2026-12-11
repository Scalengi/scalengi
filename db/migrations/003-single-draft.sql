-- Scalengi 1.1.0: published version and one draft (ADR 0043).
--
-- A frozen copy is in force from `published_at` until `superseded_at`. A copy that never
-- came into force has no `published_at`: it is internal and never listed. The five 1.0
-- statuses stay on the existing rows; open 1.0 reviews are closed and every diagram starts
-- with its draft in progress.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.process_versions
    ADD COLUMN published_at timestamp with time zone,
    ADD COLUMN superseded_at timestamp with time zone,
    ADD CONSTRAINT process_versions_force_check
        CHECK (superseded_at IS NULL OR (published_at IS NOT NULL AND superseded_at >= published_at));

GRANT UPDATE(published_at) ON TABLE public.process_versions TO scalengi_app;
GRANT UPDATE(superseded_at) ON TABLE public.process_versions TO scalengi_app;

-- The publication in force, and the copies that were once in force.
UPDATE public.process_versions v
   SET published_at = coalesce(
         (SELECT min(e.created_at) FROM public.process_version_events e
           WHERE e.org_id = v.org_id AND e.process_id = v.process_id AND e.version_id = v.id
             AND e.action = 'publish'),
         v.updated_at)
 WHERE v.status = 'published';
UPDATE public.process_versions v
   SET published_at = p.published,
       superseded_at = greatest(p.published, coalesce(
         (SELECT max(e.created_at) FROM public.process_version_events e
           WHERE e.org_id = v.org_id AND e.process_id = v.process_id AND e.version_id = v.id
             AND e.to_status = 'archived'),
         v.updated_at))
  FROM (SELECT e.org_id, e.process_id, e.version_id, min(e.created_at) AS published
          FROM public.process_version_events e
         WHERE e.action = 'publish'
         GROUP BY e.org_id, e.process_id, e.version_id) p
 WHERE v.status = 'archived'
   AND p.org_id = v.org_id AND p.process_id = v.process_id AND p.version_id = v.id;

-- Open 1.0 reviews are closed: the draft starts in progress, with no approval.
INSERT INTO public.process_version_events(org_id, process_id, version_id, sequence, actor_id,
    action, from_status, to_status, reason)
SELECT v.org_id, v.process_id, v.id, v.state_version + 1, v.created_by, 'withdraw',
       v.status, 'draft', 'Closed by the upgrade to Scalengi 1.1'
  FROM public.process_versions v
 WHERE v.status IN ('review', 'approved') AND v.state_version < 200;
UPDATE public.process_versions
   SET status = 'draft', state_version = state_version + 1, updated_at = now()
 WHERE status IN ('review', 'approved') AND state_version < 200;

UPDATE public.processes p
   SET status = CASE WHEN EXISTS(SELECT 1 FROM public.process_versions v
                                  WHERE v.org_id = p.org_id AND v.process_id = p.id
                                    AND v.status = 'published')
                     THEN 'active' ELSE 'draft' END
 WHERE p.status = 'review';

CREATE INDEX process_versions_in_force ON public.process_versions(org_id, process_id, published_at DESC)
    WHERE published_at IS NOT NULL;

INSERT INTO public.schema_migrations(version) VALUES ('003');
COMMIT;
