-- Scalengi 1.0.1.
--
-- The diagrams an account may read, computed once per query instead of once per row,
-- an index for the organizations of an account, and the link revision of the diagrams
-- whose linked inventory object is deleted.
BEGIN;
SET LOCAL client_min_messages = warning;

-- Same rule as scalengi_can_read_process, for every diagram of the organization at once.
-- The two must stay identical: the integration tests compare them diagram by diagram.
CREATE FUNCTION public.scalengi_readable_processes(organization uuid, actor uuid) RETURNS SETOF uuid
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
 (p.status IN ('active','review') AND NOT EXISTS(SELECT 1 FROM catalog_validation cv WHERE cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id AND cv.enabled)) OR
 (p.status='active' AND NOT EXISTS(SELECT 1 FROM modeling_documents d WHERE d.org_id=p.org_id AND d.id=p.id)) OR
 EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.stage,r.steps FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.steps->r.stage->'validators','[]'::jsonb)||coalesce(r.steps->r.stage->'backups','[]'::jsonb)) s
  WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='review' AND (
  (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
  (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=p.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))) OR
 scalengi_reads_draft(p.org_id,p.id,actor)
 ) $$;

REVOKE ALL ON FUNCTION public.scalengi_readable_processes(organization uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_readable_processes(organization uuid, actor uuid) TO scalengi_app;

-- Organizations of an account, and the capacity check, look memberships up by account.
CREATE INDEX memberships_user_org ON public.memberships USING btree (user_id, org_id);

-- Deleting an inventory object removes its diagram links by cascade: the diagrams that
-- pointed at it get a new link revision, so their versions see the change.
CREATE FUNCTION public.scalengi_object_links_gone() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  INSERT INTO modeling_link_heads(org_id, process_id, revision)
  SELECT DISTINCT l.org_id, l.process_id, 1 FROM modeling_process_links l
   WHERE l.org_id = OLD.org_id AND l.target_object_id = OLD.id
  ON CONFLICT (org_id, process_id) DO UPDATE SET revision = modeling_link_heads.revision + 1;
  RETURN OLD;
END $$;

REVOKE ALL ON FUNCTION public.scalengi_object_links_gone() FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_object_links_gone() TO scalengi_app;

CREATE TRIGGER inventory_object_links_gone BEFORE DELETE ON public.inventory_objects
    FOR EACH ROW EXECUTE FUNCTION public.scalengi_object_links_gone();

INSERT INTO public.schema_migrations(version) VALUES ('002');
COMMIT;
