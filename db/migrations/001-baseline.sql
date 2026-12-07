-- Scalengi 1.0.0 baseline schema.
--
-- The whole Core schema of release 1.0.0 in one migration: every installation starts
-- here. Applied by the PostgreSQL bootstrap (deploy/compose.database.yml) or by
-- `scalengi-core-api migrate` with the migrator role. Later changes go in new files.
BEGIN;
SET LOCAL check_function_bodies = false;
SET LOCAL client_min_messages = warning;

--
-- Name: account_id_for_email(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.account_id_for_email(target_email text) RETURNS uuid
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$ SELECT id FROM accounts WHERE lower(email)=lower(target_email) $$;

--
-- Name: audit_resource_name(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_resource_name(org uuid, resource uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(
    (SELECT p.name FROM processes p WHERE p.org_id=org AND p.id=resource),
    (SELECT c.name FROM catalogs c WHERE c.org_id=org AND c.id=resource),
    (SELECT c.name FROM categories c WHERE c.org_id=org AND c.id=resource),
    (SELECT d.name FROM inventory_definitions d WHERE d.org_id=org AND d.id=resource),
    (SELECT r.name FROM business_roles r WHERE r.org_id=org AND r.id=resource),
    (SELECT r.name FROM access_roles r WHERE r.org_id=org AND r.id=resource),
    (SELECT v.name FROM inventory_list_views v WHERE v.org_id=org AND v.id=resource),
    (SELECT l.label FROM inventory_layers l WHERE l.org_id=org AND l.id=resource),
    (SELECT t.name FROM odata_feed_tokens t WHERE t.org_id=org AND t.id=resource),
    (SELECT u.name FROM accounts u WHERE u.id=resource),
    (SELECT o.name FROM organizations o WHERE o.id=resource AND o.id=org))
$$;

--
-- Name: purge_audit_events(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_audit_events() RETURNS bigint
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  WITH gone AS (
    DELETE FROM audit_events e USING organizations o
    WHERE o.id=e.org_id AND o.audit_retention_days>0
      AND e.created_at<now()-make_interval(days=>o.audit_retention_days)
    RETURNING 1)
  SELECT count(*) FROM gone
$$;

--
-- Name: scalengi_access_role_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_access_role_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'system key is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

--
-- Name: scalengi_account_access(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_account_access() RETURNS TABLE(org_id uuid, access_role_id uuid, permissions text[], access_role_name text, access_role_system_key text, access_role_renamed boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT m.org_id, m.access_role_id,
         coalesce(array_agg(p.permission ORDER BY p.permission) FILTER (WHERE p.permission IS NOT NULL), ARRAY[]::text[]),
         r.name, r.system_key, coalesce(r.renamed, false)
  FROM memberships m
  LEFT JOIN access_roles r ON r.org_id = m.org_id AND r.id = m.access_role_id
  LEFT JOIN access_role_permissions p ON p.org_id = m.org_id AND p.role_id = m.access_role_id
  WHERE m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND m.deactivated_at IS NULL
  GROUP BY m.org_id, m.access_role_id, r.name, r.system_key, r.renamed
$$;

--
-- Name: scalengi_actor_access(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_actor_access() RETURNS TABLE(governance text, access_role_id uuid, system_key text, permissions text[])
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT m.role, r.id, r.system_key,
         coalesce(array_agg(p.permission ORDER BY p.permission) FILTER (WHERE p.permission IS NOT NULL), ARRAY[]::text[])
  FROM memberships m
  JOIN access_roles r ON r.org_id = m.org_id AND r.id = m.access_role_id
  LEFT JOIN access_role_permissions p ON p.org_id = r.org_id AND p.role_id = r.id
  WHERE m.org_id = nullif(current_setting('app.org_id', true), '')::uuid
    AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND m.deactivated_at IS NULL
  GROUP BY m.role, r.id, r.system_key
$$;

--
-- Name: scalengi_actor_can(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_actor_can(permission text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM scalengi_actor_access() x WHERE x.governance IN ('owner','admin') OR permission = ANY(x.permissions)) $$;

--
-- Name: scalengi_attachable_account(text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_attachable_account(target_email text, organization uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT a.id FROM accounts a WHERE lower(a.email)=lower(target_email)
  AND NOT EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=a.id AND m.org_id<>organization) $$;

--
-- Name: scalengi_awaits_decision(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_awaits_decision(organization uuid, process uuid, actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.round,r.stage,r.steps,r.submitted_by,r.author_can_validate,r.multi_step_validator FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  WHERE v.org_id=organization AND v.process_id=process AND v.status='review'
  AND jsonb_typeof(r.steps)='array' AND jsonb_array_length(r.steps)>r.stage
  AND (r.author_can_validate OR (v.created_by<>actor AND r.submitted_by<>actor))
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

--
-- Name: scalengi_can_read_catalog(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_can_read_catalog(organization uuid, catalog uuid, actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM catalogs c JOIN memberships m ON m.org_id=c.org_id AND m.user_id=actor WHERE c.org_id=organization AND c.id=catalog AND (m.role IN ('owner','admin') OR c.owner_id=actor OR EXISTS(SELECT 1 FROM catalog_permissions cp WHERE cp.org_id=c.org_id AND cp.catalog_id=c.id AND (cp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cp.org_id AND rm.user_id=actor AND rm.role_id=cp.role_id))))) $$;

--
-- Name: scalengi_can_read_process(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_can_read_process(organization uuid, process uuid, actor uuid) RETURNS boolean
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
 (p.status IN ('active','review') AND NOT EXISTS(SELECT 1 FROM catalog_validation cv WHERE cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id AND cv.enabled)) OR
 (p.status='active' AND NOT EXISTS(SELECT 1 FROM modeling_documents d WHERE d.org_id=p.org_id AND d.id=p.id)) OR
 EXISTS(SELECT 1 FROM process_versions v
  CROSS JOIN LATERAL (SELECT r.stage,r.steps FROM process_reviews r WHERE r.org_id=v.org_id AND r.process_id=v.process_id AND r.version_id=v.id ORDER BY r.round DESC LIMIT 1) r
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.steps->r.stage->'validators','[]'::jsonb)||coalesce(r.steps->r.stage->'backups','[]'::jsonb)) s
  WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='review' AND (
  (s->>'subjectType'='user' AND s->>'subjectId'=actor::text) OR
  (s->>'subjectType'='role' AND EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=p.org_id AND rm.user_id=actor AND rm.role_id::text=s->>'subjectId')))) OR
 scalengi_reads_draft(p.org_id,p.id,actor)
 )) $$;

--
-- Name: scalengi_category_right(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_category_right(organization uuid, category uuid, actor uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN bool_or(cg.permission='edit') THEN 'edit' WHEN bool_or(cg.permission='create') THEN 'create' WHEN count(*)>0 THEN 'view' END FROM category_permissions cg WHERE cg.org_id=organization AND cg.category_id=category AND (cg.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cg.org_id AND rm.user_id=actor AND rm.role_id=cg.role_id)) $$;

--
-- Name: scalengi_default_permissions(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_default_permissions(system_key text) RETURNS text[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE system_key
    WHEN 'member' THEN ARRAY['process.read','process.edit','process.export','process.share','process.versions','process.comment','catalog.create_process','catalog.import','catalog.configure','inventory.read','inventory.browse']
    WHEN 'viewer' THEN ARRAY['process.read','process.export','process.comment','inventory.read','inventory.browse']
    ELSE ARRAY[]::text[] END
$$;

--
-- Name: scalengi_inventory_grant(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_inventory_grant(organization uuid, inventory uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE
  WHEN EXISTS(SELECT 1 FROM memberships m WHERE m.org_id=organization AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND m.role IN ('owner','admin')) THEN 'admin'
  ELSE (SELECT CASE WHEN bool_or(ip.permission='edit') THEN 'edit' WHEN count(*)>0 THEN 'view' END FROM inventory_permissions ip WHERE ip.org_id=organization AND ip.inventory_id=inventory AND (ip.user_id=nullif(current_setting('app.user_id',true),'')::uuid OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=ip.org_id AND rm.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND rm.role_id=ip.role_id)))
 END $$;

--
-- Name: scalengi_membership_access(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_membership_access() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE wanted text; current_key text;
BEGIN
  wanted := CASE WHEN NEW.role IN ('owner','admin') THEN 'admin' ELSE 'member' END;
  IF NEW.access_role_id IS NOT NULL THEN
    SELECT system_key INTO current_key FROM access_roles WHERE org_id = NEW.org_id AND id = NEW.access_role_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'unknown access role' USING ERRCODE = '23503'; END IF;
  END IF;
  IF NEW.access_role_id IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.role IS DISTINCT FROM OLD.role AND NEW.access_role_id = OLD.access_role_id
         AND (wanted = 'admin') <> (current_key IS NOT DISTINCT FROM 'admin')) THEN
    PERFORM scalengi_seed_access_roles(NEW.org_id);
    SELECT id, system_key INTO NEW.access_role_id, current_key FROM access_roles
      WHERE org_id = NEW.org_id AND system_key = wanted;
  END IF;
  IF (wanted = 'admin') <> (current_key IS NOT DISTINCT FROM 'admin') THEN
    RAISE EXCEPTION 'access role contradicts governance level' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

--
-- Name: scalengi_note_first_membership(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_note_first_membership() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE accounts SET first_membership_at = now() WHERE id = NEW.user_id AND first_membership_at IS NULL;
  RETURN NEW;
END $$;

--
-- Name: scalengi_provision_account(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_provision_account(account uuid, account_email text, account_name text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  existing uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM scalengi_actor_access() a
    WHERE a.governance IN ('owner', 'admin') OR 'members.manage' = ANY(a.permissions)
  ) THEN
    RAISE EXCEPTION 'account provisioning refused' USING ERRCODE = '42501';
  END IF;
  IF account IS NULL OR account_email IS NULL OR account_name IS NULL
     OR char_length(account_email) NOT BETWEEN 3 AND 254
     OR char_length(account_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid account' USING ERRCODE = '22023';
  END IF;
  SELECT id INTO existing FROM accounts WHERE lower(email) = lower(account_email);
  IF existing IS NOT NULL THEN
    RETURN existing;
  END IF;
  INSERT INTO accounts(id, email, name) VALUES (account, account_email, account_name)
    ON CONFLICT (id) DO NOTHING;
  RETURN account;
END
$$;

--
-- Name: scalengi_public_branding(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_public_branding(designated uuid) RETURNS TABLE(tool_name text, icon bytea, icon_type text, logo bytea, logo_type text, updated_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT b.tool_name, b.icon, b.icon_type, b.logo, b.logo_type, b.updated_at
  FROM organization_branding b
  WHERE b.org_id = coalesce(designated,
    (SELECT min(o.id::text)::uuid FROM organizations o HAVING count(*) = 1))
$$;

--
-- Name: scalengi_reader_text(uuid, uuid, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_reader_text(organization uuid, process uuid, actor uuid, field text, current text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN scalengi_reads_draft(organization,process,actor) THEN current
 ELSE coalesce((SELECT v.metadata->>field FROM process_versions v WHERE v.org_id=organization AND v.process_id=process AND v.status='published'),current) END $$;

--
-- Name: scalengi_reads_draft(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_reads_draft(organization uuid, process uuid, actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM processes p JOIN catalogs c ON c.org_id=p.org_id AND c.id=p.catalog_id JOIN memberships m ON m.org_id=p.org_id AND m.user_id=actor
 WHERE p.org_id=organization AND p.id=process AND (
 m.role IN ('owner','admin') OR
 ((c.owner_id=actor OR EXISTS(SELECT 1 FROM catalog_permissions cp WHERE cp.org_id=p.org_id AND cp.catalog_id=c.id AND cp.permission='manage' AND (cp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cp.org_id AND rm.user_id=actor AND rm.role_id=cp.role_id))))
  AND (scalengi_actor_can('process.edit') OR scalengi_actor_can('process.versions'))) OR
 (scalengi_actor_can('process.edit') AND (
  EXISTS(SELECT 1 FROM process_permissions pp WHERE pp.org_id=p.org_id AND pp.process_id=p.id AND pp.permission='edit' AND (pp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=pp.org_id AND rm.user_id=actor AND rm.role_id=pp.role_id))) OR
  (p.category_id IS NOT NULL AND scalengi_category_right(p.org_id,p.category_id,actor)='edit') OR
  (p.owner_id=actor AND (EXISTS(SELECT 1 FROM catalog_permissions cp WHERE cp.org_id=p.org_id AND cp.catalog_id=c.id AND cp.permission IN ('create_process','manage') AND (cp.user_id=actor OR EXISTS(SELECT 1 FROM role_members rm WHERE rm.org_id=cp.org_id AND rm.user_id=actor AND rm.role_id=cp.role_id))) OR
   (p.category_id IS NOT NULL AND scalengi_category_right(p.org_id,p.category_id,actor) IN ('create','edit'))))))
 )) $$;

--
-- Name: scalengi_revoke_feed_tokens(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_revoke_feed_tokens(account uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE revoked integer;
BEGIN
  IF account IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid AND NOT (
    EXISTS (SELECT 1 FROM scalengi_actor_access() x
            WHERE x.governance IN ('owner', 'admin') OR 'members.manage' = ANY(x.permissions))
    AND EXISTS (SELECT 1 FROM memberships m
                WHERE m.user_id = account AND m.org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  ) THEN
    RAISE EXCEPTION 'feed token revocation refused' USING ERRCODE = '42501';
  END IF;
  UPDATE odata_feed_tokens SET revoked_at = now() WHERE user_id = account AND revoked_at IS NULL;
  GET DIAGNOSTICS revoked = ROW_COUNT;
  RETURN revoked;
END $$;

--
-- Name: scalengi_save_sso_provisioning(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_save_sso_provisioning(organization uuid, role uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF organization IS DISTINCT FROM nullif(current_setting('app.org_id', true), '')::uuid
     OR NOT EXISTS (SELECT 1 FROM scalengi_actor_access()) THEN
    RAISE EXCEPTION 'provisioning settings refused' USING ERRCODE = '42501';
  END IF;
  IF role IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM access_roles r WHERE r.org_id = organization AND r.id = role
      AND r.system_key IS DISTINCT FROM 'admin') THEN
    RAISE EXCEPTION 'unknown access role' USING ERRCODE = '23503';
  END IF;
  INSERT INTO instance_sso_provisioning(singleton, org_id, access_role_id, updated_at)
    VALUES (true, organization, role, now())
    ON CONFLICT (singleton) DO UPDATE SET org_id = excluded.org_id,
      access_role_id = excluded.access_role_id, updated_at = now();
END $$;

--
-- Name: scalengi_seed_access_roles(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_seed_access_roles(organization uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE k text; role_id uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['admin','member','viewer'] LOOP
    IF NOT EXISTS (SELECT 1 FROM access_roles WHERE org_id = organization AND system_key = k) THEN
      role_id := gen_random_uuid();
      INSERT INTO access_roles(org_id, id, system_key, name)
        VALUES (organization, role_id, k, CASE k WHEN 'admin' THEN 'Administrateur' WHEN 'member' THEN 'Membre' ELSE 'Lecteur' END);
      INSERT INTO access_role_permissions(org_id, role_id, permission)
        SELECT organization, role_id, p FROM unnest(scalengi_default_permissions(k)) AS p;
    END IF;
  END LOOP;
END $$;

--
-- Name: scalengi_seed_organization_roles(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_seed_organization_roles() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN PERFORM scalengi_seed_access_roles(NEW.id); RETURN NEW; END $$;

--
-- Name: scalengi_shown_status(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- The status an actor is shown. Under a circuit, a reader of the published version sees
-- Actif while a new version is in review: the review is not theirs to know about.
CREATE FUNCTION public.scalengi_shown_status(organization uuid, process uuid, actor uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN p.status='review'
  AND EXISTS(SELECT 1 FROM catalog_validation cv WHERE cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id AND cv.enabled)
  AND EXISTS(SELECT 1 FROM process_versions v WHERE v.org_id=p.org_id AND v.process_id=p.id AND v.status='published')
  AND NOT scalengi_reads_draft(p.org_id,p.id,actor)
  AND NOT scalengi_awaits_decision(p.org_id,p.id,actor)
 THEN 'active' ELSE p.status END FROM processes p WHERE p.org_id=organization AND p.id=process $$;

--
-- Name: scalengi_source_interval(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_source_interval(schedule text, every integer) RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE schedule
    WHEN 'minutes' THEN make_interval(mins => every)
    WHEN 'hours' THEN make_interval(hours => every)
    WHEN 'days' THEN make_interval(days => every)
  END
$$;

--
-- Name: scalengi_sso_attach(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.scalengi_sso_attach(designated uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  account uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  organization uuid;
  chosen uuid;
  role uuid;
BEGIN
  IF account IS NULL
     OR NOT EXISTS (SELECT 1 FROM accounts WHERE id = account AND first_membership_at IS NULL)
     OR EXISTS (SELECT 1 FROM memberships WHERE user_id = account) THEN
    RETURN NULL;
  END IF;
  SELECT s.org_id, s.access_role_id INTO organization, chosen FROM instance_sso_provisioning s;
  IF organization IS NULL THEN
    SELECT o.id INTO organization FROM organizations o WHERE o.id = designated;
  END IF;
  IF organization IS NULL AND (SELECT count(*) FROM organizations) = 1 THEN
    SELECT o.id INTO organization FROM organizations o;
  END IF;
  IF organization IS NULL
     OR (SELECT count(*) FROM memberships WHERE org_id = organization) >= 1000 THEN
    RETURN NULL;
  END IF;
  SELECT r.id INTO role FROM access_roles r
    WHERE r.org_id = organization AND r.id = chosen AND r.system_key IS DISTINCT FROM 'admin';
  IF role IS NULL THEN
    SELECT r.id INTO role FROM access_roles r WHERE r.org_id = organization AND r.system_key = 'viewer';
  END IF;
  INSERT INTO memberships(org_id, user_id, role, access_role_id) VALUES (organization, account, 'member', role);
  INSERT INTO audit_events(org_id, actor_id, action, resource_id, actor_name, actor_email, resource_name, details)
    SELECT organization, a.id, 'member.added', a.id, a.name, a.email, a.name,
           jsonb_build_object('via', 'sso', 'role', 'member', 'accessRoleId', role)
    FROM accounts a WHERE a.id = account;
  RETURN organization;
END $$;

--
-- Name: access_role_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.access_role_permissions (
    org_id uuid NOT NULL,
    role_id uuid NOT NULL,
    permission text NOT NULL,
    CONSTRAINT access_role_permissions_permission_check CHECK ((permission ~ '^[a-z][a-z0-9-]{0,39}\.[a-z][a-z_]{0,39}$'::text))
);

--
-- Name: access_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.access_roles (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    system_key text,
    name text NOT NULL,
    renamed boolean DEFAULT false NOT NULL,
    CONSTRAINT access_role_renamed_system CHECK (((NOT renamed) OR (system_key = ANY (ARRAY['member'::text, 'viewer'::text])))),
    CONSTRAINT access_roles_name_check CHECK (((length(name) >= 1) AND (length(name) <= 120))),
    CONSTRAINT access_roles_system_key_check CHECK ((system_key = ANY (ARRAY['admin'::text, 'member'::text, 'viewer'::text])))
);

--
-- Name: accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.accounts (
    id uuid NOT NULL,
    email text NOT NULL,
    name text NOT NULL,
    preferences jsonb DEFAULT '{"theme": "system", "density": "comfortable"}'::jsonb NOT NULL,
    first_membership_at timestamp with time zone
);

--
-- Name: audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_events (
    id bigint NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    resource_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    request_id text DEFAULT NULLIF(current_setting('app.request_id'::text, true), ''::text),
    client_address text DEFAULT NULLIF(current_setting('app.client_address'::text, true), ''::text),
    user_agent text DEFAULT NULLIF("left"(current_setting('app.user_agent'::text, true), 300), ''::text),
    method text DEFAULT NULLIF(current_setting('app.request_method'::text, true), ''::text),
    route text DEFAULT NULLIF(current_setting('app.request_route'::text, true), ''::text),
    actor_name text,
    actor_email text,
    resource_name text,
    details jsonb,
    CONSTRAINT audit_events_client_address_check CHECK ((char_length(client_address) <= 64)),
    CONSTRAINT audit_events_details_check CHECK (((details IS NULL) OR (jsonb_typeof(details) = 'object'::text))),
    CONSTRAINT audit_events_method_check CHECK ((char_length(method) <= 10)),
    CONSTRAINT audit_events_request_id_check CHECK ((char_length(request_id) <= 64)),
    CONSTRAINT audit_events_route_check CHECK ((char_length(route) <= 200)),
    CONSTRAINT audit_events_user_agent_check CHECK ((char_length(user_agent) <= 300))
);

--
-- Name: audit_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: audit_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_events_id_seq OWNED BY public.audit_events.id;

--
-- Name: business_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.business_roles (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL,
    parent_id uuid
);

--
-- Name: catalog_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_permissions (
    org_id uuid NOT NULL,
    catalog_id uuid NOT NULL,
    id uuid NOT NULL,
    user_id uuid,
    role_id uuid,
    permission text NOT NULL,
    CONSTRAINT catalog_permissions_check CHECK (((user_id IS NULL) <> (role_id IS NULL))),
    CONSTRAINT catalog_permissions_permission_check CHECK ((permission = ANY (ARRAY['view'::text, 'create_process'::text, 'manage'::text])))
);

--
-- Name: catalog_validation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_validation (
    org_id uuid NOT NULL,
    catalog_id uuid NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    steps jsonb DEFAULT '[]'::jsonb NOT NULL,
    author_can_validate boolean DEFAULT false NOT NULL,
    multi_step_validator boolean DEFAULT false NOT NULL,
    reminder_days integer,
    revision integer DEFAULT 1 NOT NULL,
    CONSTRAINT catalog_validation_reminder_days_check CHECK (((reminder_days >= 1) AND (reminder_days <= 60))),
    CONSTRAINT catalog_validation_revision_check CHECK (((revision >= 1) AND (revision <= 1000000))),
    CONSTRAINT catalog_validation_steps_check CHECK (((jsonb_typeof(steps) = 'array'::text) AND (jsonb_array_length(steps) <= 3)))
);

ALTER TABLE ONLY public.catalog_validation FORCE ROW LEVEL SECURITY;

--
-- Name: catalogs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalogs (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    icon text DEFAULT 'folder'::text NOT NULL,
    library_keys text[] DEFAULT '{}'::text[] NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    level_labels text[] DEFAULT '{}'::text[] NOT NULL,
    children_title text,
    show_numbering boolean DEFAULT false NOT NULL,
    inventory_ids uuid[],
    CONSTRAINT catalogs_children_title_check CHECK (((children_title IS NULL) OR (((length(children_title) >= 1) AND (length(children_title) <= 120)) AND (children_title = btrim(children_title))))),
    CONSTRAINT catalogs_inventory_ids_check CHECK (((inventory_ids IS NULL) OR (cardinality(inventory_ids) <= 500))),
    CONSTRAINT catalogs_level_labels_check CHECK (((cardinality(level_labels) <= 5) AND (array_position(level_labels, NULL::text) IS NULL))),
    CONSTRAINT catalogs_version_check CHECK ((version > 0))
);

--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    org_id uuid NOT NULL,
    catalog_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    CONSTRAINT categories_position_check CHECK ((("position" >= 0) AND ("position" <= 10000)))
);

--
-- Name: category_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.category_permissions (
    org_id uuid NOT NULL,
    category_id uuid NOT NULL,
    id uuid NOT NULL,
    user_id uuid,
    role_id uuid,
    permission text NOT NULL,
    CONSTRAINT category_permissions_check CHECK (((user_id IS NULL) <> (role_id IS NULL))),
    CONSTRAINT category_permissions_permission_check CHECK ((permission = ANY (ARRAY['view'::text, 'create'::text, 'edit'::text])))
);

ALTER TABLE ONLY public.category_permissions FORCE ROW LEVEL SECURITY;

--
-- Name: category_validation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.category_validation (
    org_id uuid NOT NULL,
    category_id uuid NOT NULL,
    steps jsonb NOT NULL,
    author_can_validate boolean DEFAULT false NOT NULL,
    multi_step_validator boolean DEFAULT false NOT NULL,
    CONSTRAINT category_validation_steps_check CHECK (((jsonb_typeof(steps) = 'array'::text) AND ((jsonb_array_length(steps) >= 1) AND (jsonb_array_length(steps) <= 3))))
);

ALTER TABLE ONLY public.category_validation FORCE ROW LEVEL SECURITY;

--
-- Name: extension_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.extension_events (
    id uuid NOT NULL,
    sequence bigint NOT NULL,
    org_id uuid NOT NULL,
    extension text NOT NULL,
    kind text NOT NULL,
    actor_id uuid NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    settled_at timestamp with time zone,
    outcome text,
    CONSTRAINT extension_events_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT extension_events_check CHECK (((settled_at IS NULL) = (outcome IS NULL))),
    CONSTRAINT extension_events_extension_check CHECK ((extension ~ '^[a-z][a-z0-9-]{0,31}$'::text)),
    CONSTRAINT extension_events_kind_check CHECK ((kind ~ '^[A-Za-z]{1,64}$'::text)),
    CONSTRAINT extension_events_outcome_check CHECK ((outcome = ANY (ARRAY['delivered'::text, 'rejected'::text]))),
    CONSTRAINT extension_events_payload_check CHECK ((pg_column_size(payload) <= 1000000))
);

ALTER TABLE ONLY public.extension_events FORCE ROW LEVEL SECURITY;

--
-- Name: extension_events_sequence_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.extension_events ALTER COLUMN sequence ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.extension_events_sequence_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: extension_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.extension_migrations (
    extension text NOT NULL,
    version text NOT NULL,
    sha256 text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: favorites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.favorites (
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    process_id uuid NOT NULL
);

--
-- Name: feedback_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_messages (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    thread_id uuid NOT NULL,
    process_id uuid NOT NULL,
    parent_id uuid,
    author_id uuid,
    author_name text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    fingerprint text NOT NULL,
    CONSTRAINT feedback_messages_author_name_check CHECK ((char_length(author_name) <= 500)),
    CONSTRAINT feedback_messages_check CHECK ((((parent_id IS NULL) AND (id = thread_id)) OR ((parent_id IS NOT NULL) AND (id <> thread_id)))),
    CONSTRAINT feedback_messages_content_check CHECK ((((char_length(content) >= 1) AND (char_length(content) <= 5000)) AND (content = btrim(content))))
);

ALTER TABLE ONLY public.feedback_messages FORCE ROW LEVEL SECURITY;

--
-- Name: feedback_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_requests (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    process_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.feedback_requests FORCE ROW LEVEL SECURITY;

--
-- Name: feedback_threads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_threads (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    process_id uuid NOT NULL,
    element_id text,
    element_label text,
    status text DEFAULT 'new'::text NOT NULL,
    highlighted boolean DEFAULT false NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT feedback_threads_element_id_check CHECK (((char_length(element_id) >= 1) AND (char_length(element_id) <= 120))),
    CONSTRAINT feedback_threads_status_check CHECK ((status = ANY (ARRAY['new'::text, 'in_review'::text, 'resolved'::text]))),
    CONSTRAINT feedback_threads_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint)))
);

ALTER TABLE ONLY public.feedback_threads FORCE ROW LEVEL SECURITY;

--
-- Name: feedback_votes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feedback_votes (
    org_id uuid NOT NULL,
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    vote smallint NOT NULL,
    CONSTRAINT feedback_votes_vote_check CHECK ((vote = ANY (ARRAY['-1'::integer, 1])))
);

ALTER TABLE ONLY public.feedback_votes FORCE ROW LEVEL SECURITY;

--
-- Name: instance_sso_provisioning; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instance_sso_provisioning (
    singleton boolean DEFAULT true NOT NULL,
    org_id uuid NOT NULL,
    access_role_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT instance_sso_provisioning_singleton_check CHECK (singleton)
);

--
-- Name: inventory_definitions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_definitions (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    icon text NOT NULL,
    color text NOT NULL,
    attributes jsonb NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    restricted boolean DEFAULT false NOT NULL,
    layer_id uuid,
    attribute_groups jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT inventory_definitions_attribute_groups_check CHECK (((jsonb_typeof(attribute_groups) = 'array'::text) AND (jsonb_array_length(attribute_groups) <= 20))),
    CONSTRAINT inventory_definitions_attributes_check CHECK ((jsonb_typeof(attributes) = 'array'::text)),
    CONSTRAINT inventory_definitions_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint)))
);

ALTER TABLE ONLY public.inventory_definitions FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_layers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_layers (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    label text NOT NULL,
    "position" integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_layers_label_check CHECK (((length(label) >= 1) AND (length(label) <= 120))),
    CONSTRAINT inventory_layers_position_check CHECK ((("position" >= 0) AND ("position" <= 999)))
);

ALTER TABLE ONLY public.inventory_layers FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_list_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_list_views (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    name text NOT NULL,
    visibility text NOT NULL,
    settings jsonb NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_list_views_name_check CHECK (((length(name) >= 1) AND (length(name) <= 120))),
    CONSTRAINT inventory_list_views_settings_check CHECK ((jsonb_typeof(settings) = 'object'::text)),
    CONSTRAINT inventory_list_views_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT inventory_list_views_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'organization'::text])))
);

ALTER TABLE ONLY public.inventory_list_views FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_objects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_objects (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    id uuid NOT NULL,
    "values" jsonb NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_objects_values_check CHECK ((jsonb_typeof("values") = 'object'::text)),
    CONSTRAINT inventory_objects_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint)))
);

ALTER TABLE ONLY public.inventory_objects FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_permissions (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    id uuid NOT NULL,
    user_id uuid,
    role_id uuid,
    permission text NOT NULL,
    CONSTRAINT inventory_permissions_check CHECK (((user_id IS NULL) <> (role_id IS NULL))),
    CONSTRAINT inventory_permissions_permission_check CHECK ((permission = ANY (ARRAY['view'::text, 'edit'::text])))
);

ALTER TABLE ONLY public.inventory_permissions FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_relation_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_relation_types (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    attribute_id uuid NOT NULL,
    target_inventory_id uuid NOT NULL
);

ALTER TABLE ONLY public.inventory_relation_types FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_relations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_relations (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    source_id uuid NOT NULL,
    attribute_id uuid NOT NULL,
    target_inventory_id uuid NOT NULL,
    target_id uuid NOT NULL
);

ALTER TABLE ONLY public.inventory_relations FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_source_objects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_source_objects (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    object_id uuid NOT NULL,
    source_key text NOT NULL,
    missing boolean DEFAULT false NOT NULL,
    seen_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_source_objects_source_key_check CHECK (((length(source_key) >= 1) AND (length(source_key) <= 500)))
);

ALTER TABLE ONLY public.inventory_source_objects FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_source_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_source_runs (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    id uuid NOT NULL,
    trigger text NOT NULL,
    status text NOT NULL,
    created integer DEFAULT 0 NOT NULL,
    updated integer DEFAULT 0 NOT NULL,
    missing integer DEFAULT 0 NOT NULL,
    error text,
    error_detail text,
    actor_id uuid NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT inventory_source_runs_created_check CHECK ((created >= 0)),
    CONSTRAINT inventory_source_runs_error_check CHECK (((error IS NULL) OR (length(error) <= 80))),
    CONSTRAINT inventory_source_runs_error_detail_check CHECK (((error_detail IS NULL) OR (length(error_detail) <= 200))),
    CONSTRAINT inventory_source_runs_missing_check CHECK ((missing >= 0)),
    CONSTRAINT inventory_source_runs_status_check CHECK ((status = ANY (ARRAY['running'::text, 'succeeded'::text, 'failed'::text]))),
    CONSTRAINT inventory_source_runs_trigger_check CHECK ((trigger = ANY (ARRAY['manual'::text, 'schedule'::text]))),
    CONSTRAINT inventory_source_runs_updated_check CHECK ((updated >= 0))
);

ALTER TABLE ONLY public.inventory_source_runs FORCE ROW LEVEL SECURITY;

--
-- Name: inventory_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_sources (
    org_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    kind text DEFAULT 'odata'::text NOT NULL,
    service_url text NOT NULL,
    entity_set text NOT NULL,
    auth_kind text NOT NULL,
    username text DEFAULT ''::text NOT NULL,
    secret bytea,
    key_property text NOT NULL,
    mapping jsonb NOT NULL,
    schedule text NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    configured_by uuid NOT NULL,
    requested_by uuid,
    requested_at timestamp with time zone,
    next_run_at timestamp with time zone,
    lease_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    schedule_every smallint DEFAULT 1 NOT NULL,
    CONSTRAINT inventory_sources_auth_kind_check CHECK ((auth_kind = ANY (ARRAY['none'::text, 'basic'::text, 'bearer'::text]))),
    CONSTRAINT inventory_sources_entity_set_check CHECK (((length(entity_set) >= 1) AND (length(entity_set) <= 200))),
    CONSTRAINT inventory_sources_key_property_check CHECK (((length(key_property) >= 1) AND (length(key_property) <= 200))),
    CONSTRAINT inventory_sources_kind_check CHECK ((kind = 'odata'::text)),
    CONSTRAINT inventory_sources_mapping_check CHECK ((jsonb_typeof(mapping) = 'array'::text)),
    CONSTRAINT inventory_sources_schedule_check CHECK ((schedule = ANY (ARRAY['off'::text, 'minutes'::text, 'hours'::text, 'days'::text]))),
    CONSTRAINT inventory_sources_schedule_every CHECK ((((schedule_every >= 1) AND (schedule_every <= 999)) AND ((schedule <> 'minutes'::text) OR (schedule_every >= 15)))),
    CONSTRAINT inventory_sources_secret_check CHECK (((secret IS NULL) OR ((length(secret) >= 29) AND (length(secret) <= 9000)))),
    CONSTRAINT inventory_sources_service_url_check CHECK (((length(service_url) >= 9) AND (length(service_url) <= 2000))),
    CONSTRAINT inventory_sources_username_check CHECK ((length(username) <= 200)),
    CONSTRAINT inventory_sources_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint)))
);

ALTER TABLE ONLY public.inventory_sources FORCE ROW LEVEL SECURITY;

--
-- Name: memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.memberships (
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    access_role_id uuid NOT NULL,
    deactivated_at timestamp with time zone,
    CONSTRAINT membership_owner_active CHECK (((role <> 'owner'::text) OR (deactivated_at IS NULL))),
    CONSTRAINT memberships_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text])))
);

--
-- Name: modeling_commits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_commits (
    org_id uuid NOT NULL,
    document_id uuid NOT NULL,
    transaction_id uuid NOT NULL,
    revision bigint NOT NULL,
    actor_id uuid NOT NULL,
    fingerprint text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT modeling_commits_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT modeling_commits_revision_check CHECK ((revision > 0))
);

ALTER TABLE ONLY public.modeling_commits FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_documents (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    schema_version integer DEFAULT 1 NOT NULL,
    package_version text NOT NULL,
    libraries jsonb NOT NULL,
    title text NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    CONSTRAINT modeling_documents_libraries_check CHECK ((jsonb_typeof(libraries) = 'array'::text)),
    CONSTRAINT modeling_documents_revision_check CHECK (((revision >= 0) AND (revision <= '9007199254740991'::bigint))),
    CONSTRAINT modeling_documents_schema_version_check CHECK ((schema_version = 1)),
    CONSTRAINT modeling_documents_title_check CHECK ((length(title) <= 300))
);

ALTER TABLE ONLY public.modeling_documents FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_elements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_elements (
    org_id uuid NOT NULL,
    document_id uuid NOT NULL,
    id text NOT NULL,
    ordinal integer NOT NULL,
    kind text NOT NULL,
    type text NOT NULL,
    semantic_type text,
    label text NOT NULL,
    parent_id text,
    source_id text,
    target_id text,
    node_kind text GENERATED ALWAYS AS ('node'::text) STORED,
    "position" jsonb,
    size jsonb,
    source_port text,
    target_port text,
    properties jsonb NOT NULL,
    style jsonb,
    source_anchor jsonb,
    target_anchor jsonb,
    waypoints jsonb,
    attached_to_id text,
    label_offset jsonb,
    label_position jsonb,
    CONSTRAINT modeling_elements_attached_on_nodes CHECK (((kind = 'node'::text) OR (attached_to_id IS NULL))),
    CONSTRAINT modeling_elements_check CHECK ((((kind = 'node'::text) AND (source_id IS NULL) AND (target_id IS NULL) AND ("position" IS NOT NULL) AND (size IS NOT NULL)) OR ((kind = 'edge'::text) AND (source_id IS NOT NULL) AND (target_id IS NOT NULL) AND (parent_id IS NULL) AND ("position" IS NULL) AND (size IS NULL)))),
    CONSTRAINT modeling_elements_check1 CHECK (((attached_to_id IS NULL) OR (attached_to_id <> id))),
    CONSTRAINT modeling_elements_id_check CHECK (((length(id) >= 1) AND (length(id) <= 120))),
    CONSTRAINT modeling_elements_kind_check CHECK ((kind = ANY (ARRAY['node'::text, 'edge'::text]))),
    CONSTRAINT modeling_elements_label_check CHECK ((length(label) <= 300)),
    CONSTRAINT modeling_elements_label_offset_check CHECK (((label_offset IS NULL) OR (jsonb_typeof(label_offset) = 'object'::text))),
    CONSTRAINT modeling_elements_label_offset_on_nodes CHECK (((kind = 'node'::text) OR (label_offset IS NULL))),
    CONSTRAINT modeling_elements_label_position_check CHECK (((label_position IS NULL) OR (jsonb_typeof(label_position) = 'object'::text))),
    CONSTRAINT modeling_elements_label_position_on_edges CHECK (((kind = 'edge'::text) OR (label_position IS NULL))),
    CONSTRAINT modeling_elements_ordinal_check CHECK ((ordinal >= 0)),
    CONSTRAINT modeling_elements_properties_check CHECK ((jsonb_typeof(properties) = 'object'::text)),
    CONSTRAINT modeling_elements_route_on_edges CHECK (((kind = 'edge'::text) OR ((source_anchor IS NULL) AND (target_anchor IS NULL) AND (waypoints IS NULL)))),
    CONSTRAINT modeling_elements_source_anchor_check CHECK (((source_anchor IS NULL) OR (jsonb_typeof(source_anchor) = 'object'::text))),
    CONSTRAINT modeling_elements_style_check CHECK (((style IS NULL) OR (jsonb_typeof(style) = 'object'::text))),
    CONSTRAINT modeling_elements_target_anchor_check CHECK (((target_anchor IS NULL) OR (jsonb_typeof(target_anchor) = 'object'::text))),
    CONSTRAINT modeling_elements_waypoints_check CHECK (((waypoints IS NULL) OR ((jsonb_typeof(waypoints) = 'array'::text) AND (jsonb_array_length(waypoints) <= 64))))
);

ALTER TABLE ONLY public.modeling_elements FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_link_heads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_link_heads (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    CONSTRAINT modeling_link_heads_revision_check CHECK (((revision >= 0) AND (revision <= '9007199254740991'::bigint)))
);

ALTER TABLE ONLY public.modeling_link_heads FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_locks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_locks (
    org_id uuid NOT NULL,
    document_id uuid NOT NULL,
    element_id text NOT NULL,
    session_id uuid NOT NULL,
    token uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT modeling_locks_element_id_check CHECK (((length(element_id) >= 1) AND (length(element_id) <= 120)))
);

ALTER TABLE ONLY public.modeling_locks FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_process_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_process_links (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    element_id text NOT NULL,
    target_type text NOT NULL,
    target_id uuid NOT NULL,
    target_process_id uuid,
    target_object_id uuid,
    target_element_id text,
    CONSTRAINT modeling_process_links_check CHECK ((((target_type = 'process'::text) AND (target_process_id = target_id) AND (target_process_id IS NOT NULL) AND (target_object_id IS NULL)) OR ((target_type = 'inventory'::text) AND (target_object_id = target_id) AND (target_object_id IS NOT NULL) AND (target_process_id IS NULL)))),
    CONSTRAINT modeling_process_links_element_on_process CHECK (((target_element_id IS NULL) OR (target_type = 'process'::text))),
    CONSTRAINT modeling_process_links_target_element_id_check CHECK (((target_element_id IS NULL) OR ((length(target_element_id) >= 1) AND (length(target_element_id) <= 120)))),
    CONSTRAINT modeling_process_links_target_type_check CHECK ((target_type = ANY (ARRAY['process'::text, 'inventory'::text])))
);

ALTER TABLE ONLY public.modeling_process_links FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_responsibilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_responsibilities (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    element_id text NOT NULL,
    responsibility_type text NOT NULL,
    subject_type text NOT NULL,
    subject_id uuid NOT NULL,
    user_id uuid,
    role_id uuid,
    CONSTRAINT modeling_responsibilities_check CHECK ((((subject_type = 'user'::text) AND (user_id IS NOT NULL) AND (user_id = subject_id) AND (role_id IS NULL)) OR ((subject_type = 'role'::text) AND (role_id IS NOT NULL) AND (role_id = subject_id) AND (user_id IS NULL)))),
    CONSTRAINT modeling_responsibilities_responsibility_type_check CHECK ((responsibility_type = ANY (ARRAY['executor'::text, 'supervisor'::text, 'improver'::text, 'viewer'::text]))),
    CONSTRAINT modeling_responsibilities_subject_type_check CHECK ((subject_type = ANY (ARRAY['user'::text, 'role'::text])))
);

ALTER TABLE ONLY public.modeling_responsibilities FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_responsibility_heads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_responsibility_heads (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    CONSTRAINT modeling_responsibility_heads_revision_check CHECK (((revision >= 0) AND (revision <= '9007199254740991'::bigint)))
);

ALTER TABLE ONLY public.modeling_responsibility_heads FORCE ROW LEVEL SECURITY;

--
-- Name: modeling_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modeling_sessions (
    org_id uuid NOT NULL,
    document_id uuid NOT NULL,
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    color text NOT NULL,
    presence jsonb DEFAULT '{"selectedElementIds": []}'::jsonb NOT NULL,
    sequence bigint DEFAULT 0 NOT NULL,
    interaction_sequence bigint DEFAULT 0 NOT NULL,
    interaction jsonb,
    interaction_at timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT modeling_sessions_color_check CHECK ((color ~ '^#[0-9a-f]{6}$'::text)),
    CONSTRAINT modeling_sessions_interaction_sequence_check CHECK ((interaction_sequence >= 0)),
    CONSTRAINT modeling_sessions_name_check CHECK ((length(name) <= 120)),
    CONSTRAINT modeling_sessions_sequence_check CHECK ((sequence >= 0))
);

ALTER TABLE ONLY public.modeling_sessions FORCE ROW LEVEL SECURITY;

--
-- Name: notification_reads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_reads (
    notification_id uuid NOT NULL,
    user_id uuid NOT NULL,
    read_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

ALTER TABLE ONLY public.notification_reads FORCE ROW LEVEL SECURITY;

--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid NOT NULL,
    org_id uuid,
    kind text NOT NULL,
    subject text NOT NULL,
    title text NOT NULL,
    link text,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    permission text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    recipient_id uuid,
    CONSTRAINT notifications_data_check CHECK (((jsonb_typeof(data) = 'object'::text) AND (pg_column_size(data) <= 8000))),
    CONSTRAINT notifications_kind_check CHECK ((kind ~ '^[a-z][a-z0-9-]{0,39}\.[a-z][a-z0-9-]{0,39}$'::text)),
    CONSTRAINT notifications_link_check CHECK (((link IS NULL) OR ((length(link) <= 2000) AND (link ~ '^https?://'::text)))),
    CONSTRAINT notifications_permission_check CHECK ((permission ~ '^[a-z][a-z0-9-]{0,39}\.[a-z][a-z_]{0,39}$'::text)),
    CONSTRAINT notifications_subject_check CHECK (((length(subject) >= 1) AND (length(subject) <= 120))),
    CONSTRAINT notifications_title_check CHECK (((length(title) >= 1) AND (length(title) <= 200)))
);

ALTER TABLE ONLY public.notifications FORCE ROW LEVEL SECURITY;

--
-- Name: odata_feed_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.odata_feed_tokens (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    prefix text NOT NULL,
    token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone,
    CONSTRAINT odata_feed_tokens_check CHECK (((expires_at > created_at) AND (expires_at <= (created_at + '366 days'::interval)))),
    CONSTRAINT odata_feed_tokens_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 80))),
    CONSTRAINT odata_feed_tokens_prefix_check CHECK ((char_length(prefix) = 8)),
    CONSTRAINT odata_feed_tokens_token_hash_check CHECK ((char_length(token_hash) = 64))
);

ALTER TABLE ONLY public.odata_feed_tokens FORCE ROW LEVEL SECURITY;

--
-- Name: organization_branding; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organization_branding (
    org_id uuid NOT NULL,
    tool_name text,
    icon bytea,
    icon_type text,
    logo bytea,
    logo_type text,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT organization_branding_check CHECK (((icon IS NULL) = (icon_type IS NULL))),
    CONSTRAINT organization_branding_check1 CHECK (((logo IS NULL) = (logo_type IS NULL))),
    CONSTRAINT organization_branding_icon_check CHECK ((octet_length(icon) <= 102400)),
    CONSTRAINT organization_branding_icon_type_check CHECK ((icon_type = ANY (ARRAY['image/png'::text, 'image/svg+xml'::text, 'image/x-icon'::text]))),
    CONSTRAINT organization_branding_logo_check CHECK ((octet_length(logo) <= 307200)),
    CONSTRAINT organization_branding_logo_type_check CHECK ((logo_type = ANY (ARRAY['image/png'::text, 'image/svg+xml'::text, 'image/jpeg'::text, 'image/webp'::text]))),
    CONSTRAINT organization_branding_tool_name_check CHECK (((tool_name IS NULL) OR (((char_length(tool_name) >= 1) AND (char_length(tool_name) <= 60)) AND (tool_name = btrim(tool_name)))))
);

--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid NOT NULL,
    name text NOT NULL,
    creator_id uuid NOT NULL,
    modules jsonb DEFAULT '{}'::jsonb NOT NULL,
    bpmn_guidance_enabled boolean DEFAULT false NOT NULL,
    available_locales text[] DEFAULT ARRAY['fr'::text, 'en'::text, 'es'::text] NOT NULL,
    default_locale text DEFAULT 'fr'::text NOT NULL,
    archimate_guidance_enabled boolean DEFAULT false NOT NULL,
    grafcet_guidance_enabled boolean DEFAULT false NOT NULL,
    uml_guidance_enabled boolean DEFAULT false NOT NULL,
    responsibility_mode text DEFAULT 'both'::text NOT NULL,
    inventory_layers_version bigint DEFAULT 1 NOT NULL,
    audit_retention_days integer DEFAULT 365 NOT NULL,
    CONSTRAINT organization_modules_booleans CHECK (((jsonb_typeof(modules) = 'object'::text) AND (NOT jsonb_path_exists(modules, '$.*?(@.type() != "boolean")'::jsonpath)))),
    CONSTRAINT organizations_audit_retention_days_check CHECK (((audit_retention_days >= 0) AND (audit_retention_days <= 3650))),
    CONSTRAINT organizations_default_locale_available CHECK ((default_locale = ANY (available_locales))),
    CONSTRAINT organizations_inventory_layers_version_check CHECK (((inventory_layers_version >= 1) AND (inventory_layers_version <= '9007199254740991'::bigint))),
    CONSTRAINT organizations_locales_bounded CHECK (((cardinality(available_locales) >= 1) AND (cardinality(available_locales) <= 32))),
    CONSTRAINT organizations_name_check CHECK (((length(name) >= 1) AND (length(name) <= 120))),
    CONSTRAINT organizations_responsibility_mode_check CHECK ((responsibility_mode = ANY (ARRAY['functions'::text, 'users'::text, 'both'::text])))
);

--
-- Name: process_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_imports (
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    process_id uuid NOT NULL,
    fingerprint text NOT NULL
);

ALTER TABLE ONLY public.process_imports FORCE ROW LEVEL SECURITY;

--
-- Name: process_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_permissions (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    id uuid NOT NULL,
    user_id uuid,
    role_id uuid,
    permission text NOT NULL,
    CONSTRAINT process_permissions_check CHECK (((user_id IS NULL) <> (role_id IS NULL))),
    CONSTRAINT process_permissions_permission_check CHECK ((permission = ANY (ARRAY['view'::text, 'edit'::text])))
);

ALTER TABLE ONLY public.process_permissions FORCE ROW LEVEL SECURITY;

--
-- Name: process_public_shares; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_public_shares (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    id uuid NOT NULL,
    version_id uuid NOT NULL,
    token_hash text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT process_public_shares_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.process_public_shares FORCE ROW LEVEL SECURITY;

--
-- Name: process_review_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_review_decisions (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    version_id uuid NOT NULL,
    round integer NOT NULL,
    stage integer NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT process_review_decisions_action_check CHECK ((action = ANY (ARRAY['approve'::text, 'reject'::text]))),
    CONSTRAINT process_review_decisions_reason_check CHECK ((length(reason) <= 2000))
);

ALTER TABLE ONLY public.process_review_decisions FORCE ROW LEVEL SECURITY;

--
-- Name: process_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_reviews (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    version_id uuid NOT NULL,
    round integer NOT NULL,
    stage integer NOT NULL,
    steps jsonb NOT NULL,
    submitted_by uuid,
    author_can_validate boolean DEFAULT true NOT NULL,
    multi_step_validator boolean DEFAULT true NOT NULL,
    CONSTRAINT process_reviews_round_check CHECK (((round >= 1) AND (round <= 200))),
    CONSTRAINT process_reviews_stage_check CHECK (((stage >= 0) AND (stage <= 16))),
    CONSTRAINT process_reviews_steps_check CHECK (((jsonb_typeof(steps) = 'array'::text) AND (jsonb_array_length(steps) <= 16)))
);

ALTER TABLE ONLY public.process_reviews FORCE ROW LEVEL SECURITY;

--
-- Name: process_version_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_version_events (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    version_id uuid NOT NULL,
    sequence integer NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    from_status text,
    to_status text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    stage smallint,
    CONSTRAINT process_version_events_action_check CHECK ((action = ANY (ARRAY['capture'::text, 'submit'::text, 'approve'::text, 'reject'::text, 'publish'::text, 'archive'::text, 'supersede'::text, 'withdraw'::text]))),
    CONSTRAINT process_version_events_from_status_check CHECK ((from_status = ANY (ARRAY['draft'::text, 'review'::text, 'approved'::text, 'published'::text, 'archived'::text]))),
    CONSTRAINT process_version_events_reason_check CHECK ((length(reason) <= 2000)),
    CONSTRAINT process_version_events_sequence_check CHECK (((sequence >= 1) AND (sequence <= 200))),
    CONSTRAINT process_version_events_stage_check CHECK (((stage IS NULL) OR ((stage >= 0) AND (stage <= 20)))),
    CONSTRAINT process_version_events_to_status_check CHECK ((to_status = ANY (ARRAY['draft'::text, 'review'::text, 'approved'::text, 'published'::text, 'archived'::text])))
);

ALTER TABLE ONLY public.process_version_events FORCE ROW LEVEL SECURITY;

--
-- Name: process_version_restores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_version_restores (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    request_id uuid NOT NULL,
    version_id uuid NOT NULL,
    backup_version_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    fingerprint text NOT NULL,
    reason text NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT process_version_restores_reason_check CHECK (((length(reason) >= 1) AND (length(reason) <= 2000)))
);

ALTER TABLE ONLY public.process_version_restores FORCE ROW LEVEL SECURITY;

--
-- Name: process_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_versions (
    org_id uuid NOT NULL,
    process_id uuid NOT NULL,
    id uuid NOT NULL,
    number integer NOT NULL,
    request_id uuid NOT NULL,
    created_by uuid NOT NULL,
    fingerprint text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    state_version integer DEFAULT 1 NOT NULL,
    document_revision bigint NOT NULL,
    process_version integer NOT NULL,
    snapshot jsonb NOT NULL,
    metadata jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    responsibility_revision bigint DEFAULT 0 NOT NULL,
    responsibilities jsonb DEFAULT '[]'::jsonb NOT NULL,
    link_revision bigint DEFAULT 0 NOT NULL,
    links jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT process_versions_document_revision_check CHECK (((document_revision >= 0) AND (document_revision <= '9007199254740991'::bigint))),
    CONSTRAINT process_versions_link_revision_check CHECK ((link_revision >= 0)),
    CONSTRAINT process_versions_links_check CHECK ((jsonb_typeof(links) = 'array'::text)),
    CONSTRAINT process_versions_metadata_check CHECK ((jsonb_typeof(metadata) = 'object'::text)),
    CONSTRAINT process_versions_number_check CHECK (((number >= 1) AND (number <= 1000))),
    CONSTRAINT process_versions_process_version_check CHECK ((process_version > 0)),
    CONSTRAINT process_versions_responsibilities_check CHECK ((jsonb_typeof(responsibilities) = 'array'::text)),
    CONSTRAINT process_versions_responsibility_revision_check CHECK ((responsibility_revision >= 0)),
    CONSTRAINT process_versions_snapshot_check CHECK ((jsonb_typeof(snapshot) = 'object'::text)),
    CONSTRAINT process_versions_state_version_check CHECK (((state_version >= 1) AND (state_version <= 200))),
    CONSTRAINT process_versions_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'review'::text, 'approved'::text, 'published'::text, 'archived'::text])))
);

ALTER TABLE ONLY public.process_versions FORCE ROW LEVEL SECURITY;

--
-- Name: processes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.processes (
    org_id uuid NOT NULL,
    catalog_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    category_id uuid,
    status text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    parent_id uuid,
    children_title text,
    "position" integer DEFAULT 0 NOT NULL,
    CONSTRAINT processes_children_title_check CHECK (((children_title IS NULL) OR (((length(children_title) >= 1) AND (length(children_title) <= 120)) AND (children_title = btrim(children_title))))),
    CONSTRAINT processes_parent_not_self CHECK (((parent_id IS NULL) OR (parent_id <> id))),
    CONSTRAINT processes_position_check CHECK ((("position" >= 0) AND ("position" <= 10000))),
    CONSTRAINT processes_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'active'::text, 'review'::text, 'archived'::text]))),
    CONSTRAINT processes_version_check CHECK ((version > 0))
);

--
-- Name: role_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.role_members (
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role_id uuid NOT NULL
);

--
-- Name: saved_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.saved_reports (
    org_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    inventory_id uuid,
    recipe jsonb NOT NULL,
    visibility text NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source_kind text DEFAULT 'inventory'::text NOT NULL,
    CONSTRAINT saved_report_source CHECK ((((source_kind = 'inventory'::text) AND (inventory_id IS NOT NULL) AND ((recipe ->> 'schemaVersion'::text) = '1'::text)) OR ((source_kind = 'feedback'::text) AND (inventory_id IS NULL) AND ((recipe ->> 'source'::text) = 'feedback'::text) AND ((recipe ->> 'schemaVersion'::text) = '2'::text) AND ((recipe ->> 'viewType'::text) = 'verbatim-cloud'::text)))),
    CONSTRAINT saved_reports_source_kind_check CHECK ((source_kind = ANY (ARRAY['inventory'::text, 'feedback'::text]))),
    CONSTRAINT saved_reports_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT saved_reports_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'organization'::text])))
);

ALTER TABLE ONLY public.saved_reports FORCE ROW LEVEL SECURITY;

--
-- Name: scalengi_process_feedback_context; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.scalengi_process_feedback_context WITH (security_invoker='true') AS
 SELECT p.org_id,
    p.id AS process_id,
    p.name AS process_name,
    p.catalog_id,
    c.name AS catalog_name
   FROM (public.processes p
     JOIN public.catalogs c ON (((c.org_id = p.org_id) AND (c.id = p.catalog_id))))
  WHERE public.scalengi_can_read_process(p.org_id, p.id, (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid);

--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: audit_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events ALTER COLUMN id SET DEFAULT nextval('public.audit_events_id_seq'::regclass);

--
-- Name: access_role_permissions access_role_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_role_permissions
    ADD CONSTRAINT access_role_permissions_pkey PRIMARY KEY (org_id, role_id, permission);

--
-- Name: access_roles access_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_roles
    ADD CONSTRAINT access_roles_pkey PRIMARY KEY (org_id, id);

--
-- Name: accounts accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);

--
-- Name: audit_events audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);

--
-- Name: business_roles business_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_roles
    ADD CONSTRAINT business_roles_pkey PRIMARY KEY (org_id, id);

--
-- Name: catalog_permissions catalog_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_permissions
    ADD CONSTRAINT catalog_permissions_pkey PRIMARY KEY (org_id, id);

--
-- Name: catalog_validation catalog_validation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_validation
    ADD CONSTRAINT catalog_validation_pkey PRIMARY KEY (org_id, catalog_id);

--
-- Name: catalogs catalogs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalogs
    ADD CONSTRAINT catalogs_pkey PRIMARY KEY (org_id, id);

--
-- Name: categories categories_org_id_catalog_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_org_id_catalog_id_id_key UNIQUE (org_id, catalog_id, id);

--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (org_id, id);

--
-- Name: category_permissions category_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_permissions
    ADD CONSTRAINT category_permissions_pkey PRIMARY KEY (org_id, id);

--
-- Name: category_validation category_validation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_validation
    ADD CONSTRAINT category_validation_pkey PRIMARY KEY (org_id, category_id);

--
-- Name: extension_events extension_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extension_events
    ADD CONSTRAINT extension_events_pkey PRIMARY KEY (id);

--
-- Name: extension_events extension_events_sequence_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extension_events
    ADD CONSTRAINT extension_events_sequence_key UNIQUE (sequence);

--
-- Name: extension_migrations extension_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extension_migrations
    ADD CONSTRAINT extension_migrations_pkey PRIMARY KEY (extension, version);

--
-- Name: favorites favorites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT favorites_pkey PRIMARY KEY (org_id, user_id, process_id);

--
-- Name: feedback_messages feedback_messages_org_id_thread_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_org_id_thread_id_id_key UNIQUE (org_id, thread_id, id);

--
-- Name: feedback_messages feedback_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_pkey PRIMARY KEY (org_id, id);

--
-- Name: feedback_requests feedback_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_requests
    ADD CONSTRAINT feedback_requests_pkey PRIMARY KEY (org_id, id);

--
-- Name: feedback_threads feedback_threads_org_id_id_process_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_threads
    ADD CONSTRAINT feedback_threads_org_id_id_process_id_key UNIQUE (org_id, id, process_id);

--
-- Name: feedback_threads feedback_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_threads
    ADD CONSTRAINT feedback_threads_pkey PRIMARY KEY (org_id, id);

--
-- Name: feedback_votes feedback_votes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_votes
    ADD CONSTRAINT feedback_votes_pkey PRIMARY KEY (org_id, message_id, user_id);

--
-- Name: instance_sso_provisioning instance_sso_provisioning_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instance_sso_provisioning
    ADD CONSTRAINT instance_sso_provisioning_pkey PRIMARY KEY (singleton);

--
-- Name: inventory_definitions inventory_definitions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_definitions
    ADD CONSTRAINT inventory_definitions_pkey PRIMARY KEY (org_id, id);

--
-- Name: inventory_layers inventory_layers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_layers
    ADD CONSTRAINT inventory_layers_pkey PRIMARY KEY (org_id, id);

--
-- Name: inventory_list_views inventory_list_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_list_views
    ADD CONSTRAINT inventory_list_views_pkey PRIMARY KEY (org_id, id);

--
-- Name: inventory_objects inventory_objects_org_id_inventory_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_objects
    ADD CONSTRAINT inventory_objects_org_id_inventory_id_id_key UNIQUE (org_id, inventory_id, id);

--
-- Name: inventory_objects inventory_objects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_objects
    ADD CONSTRAINT inventory_objects_pkey PRIMARY KEY (org_id, id);

--
-- Name: inventory_permissions inventory_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_permissions
    ADD CONSTRAINT inventory_permissions_pkey PRIMARY KEY (org_id, id);

--
-- Name: inventory_relation_types inventory_relation_types_org_id_inventory_id_attribute_id_t_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relation_types
    ADD CONSTRAINT inventory_relation_types_org_id_inventory_id_attribute_id_t_key UNIQUE (org_id, inventory_id, attribute_id, target_inventory_id);

--
-- Name: inventory_relation_types inventory_relation_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relation_types
    ADD CONSTRAINT inventory_relation_types_pkey PRIMARY KEY (org_id, inventory_id, attribute_id);

--
-- Name: inventory_relations inventory_relations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relations
    ADD CONSTRAINT inventory_relations_pkey PRIMARY KEY (org_id, source_id, attribute_id, target_id);

--
-- Name: inventory_source_objects inventory_source_objects_org_id_inventory_id_source_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_source_objects
    ADD CONSTRAINT inventory_source_objects_org_id_inventory_id_source_key_key UNIQUE (org_id, inventory_id, source_key);

--
-- Name: inventory_source_objects inventory_source_objects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_source_objects
    ADD CONSTRAINT inventory_source_objects_pkey PRIMARY KEY (org_id, object_id);

--
-- Name: inventory_source_runs inventory_source_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_source_runs
    ADD CONSTRAINT inventory_source_runs_pkey PRIMARY KEY (org_id, id);

--
-- Name: inventory_sources inventory_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_sources
    ADD CONSTRAINT inventory_sources_pkey PRIMARY KEY (org_id, inventory_id);

--
-- Name: memberships memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_pkey PRIMARY KEY (org_id, user_id);

--
-- Name: modeling_commits modeling_commits_org_id_document_id_revision_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_commits
    ADD CONSTRAINT modeling_commits_org_id_document_id_revision_key UNIQUE (org_id, document_id, revision);

--
-- Name: modeling_commits modeling_commits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_commits
    ADD CONSTRAINT modeling_commits_pkey PRIMARY KEY (org_id, document_id, transaction_id);

--
-- Name: modeling_documents modeling_documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_documents
    ADD CONSTRAINT modeling_documents_pkey PRIMARY KEY (org_id, id);

--
-- Name: modeling_elements modeling_elements_org_id_document_id_id_kind_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_org_id_document_id_id_kind_key UNIQUE (org_id, document_id, id, kind);

--
-- Name: modeling_elements modeling_elements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_pkey PRIMARY KEY (org_id, document_id, id);

--
-- Name: modeling_link_heads modeling_link_heads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_link_heads
    ADD CONSTRAINT modeling_link_heads_pkey PRIMARY KEY (org_id, process_id);

--
-- Name: modeling_locks modeling_locks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_locks
    ADD CONSTRAINT modeling_locks_pkey PRIMARY KEY (org_id, document_id, element_id);

--
-- Name: modeling_process_links modeling_process_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_process_links
    ADD CONSTRAINT modeling_process_links_pkey PRIMARY KEY (org_id, process_id, element_id, target_type, target_id);

--
-- Name: modeling_responsibilities modeling_responsibilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_responsibilities
    ADD CONSTRAINT modeling_responsibilities_pkey PRIMARY KEY (org_id, process_id, element_id, responsibility_type, subject_type, subject_id);

--
-- Name: modeling_responsibility_heads modeling_responsibility_heads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_responsibility_heads
    ADD CONSTRAINT modeling_responsibility_heads_pkey PRIMARY KEY (org_id, process_id);

--
-- Name: modeling_sessions modeling_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_sessions
    ADD CONSTRAINT modeling_sessions_pkey PRIMARY KEY (org_id, document_id, id);

--
-- Name: notification_reads notification_reads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_reads
    ADD CONSTRAINT notification_reads_pkey PRIMARY KEY (notification_id, user_id);

--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

--
-- Name: odata_feed_tokens odata_feed_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.odata_feed_tokens
    ADD CONSTRAINT odata_feed_tokens_pkey PRIMARY KEY (org_id, id);

--
-- Name: odata_feed_tokens odata_feed_tokens_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.odata_feed_tokens
    ADD CONSTRAINT odata_feed_tokens_token_hash_key UNIQUE (token_hash);

--
-- Name: organization_branding organization_branding_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_branding
    ADD CONSTRAINT organization_branding_pkey PRIMARY KEY (org_id);

--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);

--
-- Name: process_imports process_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_imports
    ADD CONSTRAINT process_imports_pkey PRIMARY KEY (org_id, actor_id, request_id);

--
-- Name: process_permissions process_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_permissions
    ADD CONSTRAINT process_permissions_pkey PRIMARY KEY (org_id, id);

--
-- Name: process_public_shares process_public_shares_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_public_shares
    ADD CONSTRAINT process_public_shares_pkey PRIMARY KEY (org_id, process_id, id);

--
-- Name: process_public_shares process_public_shares_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_public_shares
    ADD CONSTRAINT process_public_shares_token_hash_key UNIQUE (token_hash);

--
-- Name: process_review_decisions process_review_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_review_decisions
    ADD CONSTRAINT process_review_decisions_pkey PRIMARY KEY (org_id, process_id, version_id, round, stage);

--
-- Name: process_reviews process_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_reviews
    ADD CONSTRAINT process_reviews_pkey PRIMARY KEY (org_id, process_id, version_id, round);

--
-- Name: process_version_events process_version_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_events
    ADD CONSTRAINT process_version_events_pkey PRIMARY KEY (org_id, process_id, version_id, sequence);

--
-- Name: process_version_restores process_version_restores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_restores
    ADD CONSTRAINT process_version_restores_pkey PRIMARY KEY (org_id, process_id, request_id);

--
-- Name: process_versions process_versions_org_id_process_id_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_versions
    ADD CONSTRAINT process_versions_org_id_process_id_number_key UNIQUE (org_id, process_id, number);

--
-- Name: process_versions process_versions_org_id_process_id_request_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_versions
    ADD CONSTRAINT process_versions_org_id_process_id_request_id_key UNIQUE (org_id, process_id, request_id);

--
-- Name: process_versions process_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_versions
    ADD CONSTRAINT process_versions_pkey PRIMARY KEY (org_id, process_id, id);

--
-- Name: processes processes_catalog_identity; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processes
    ADD CONSTRAINT processes_catalog_identity UNIQUE (org_id, catalog_id, id);

--
-- Name: processes processes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processes
    ADD CONSTRAINT processes_pkey PRIMARY KEY (org_id, id);

--
-- Name: role_members role_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_members
    ADD CONSTRAINT role_members_pkey PRIMARY KEY (org_id, user_id, role_id);

--
-- Name: saved_reports saved_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_reports
    ADD CONSTRAINT saved_reports_pkey PRIMARY KEY (org_id, id);

--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

--
-- Name: access_role_names; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX access_role_names ON public.access_roles USING btree (org_id, lower(name));

--
-- Name: access_role_system_keys; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX access_role_system_keys ON public.access_roles USING btree (org_id, system_key) WHERE (system_key IS NOT NULL);

--
-- Name: accounts_email; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX accounts_email ON public.accounts USING btree (lower(email));

--
-- Name: audit_events_org_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_org_created ON public.audit_events USING btree (org_id, created_at);

--
-- Name: audit_events_org_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_org_page ON public.audit_events USING btree (org_id, id DESC);

--
-- Name: business_roles_names; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX business_roles_names ON public.business_roles USING btree (org_id, lower(name));

--
-- Name: business_roles_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX business_roles_order ON public.business_roles USING btree (org_id, name, id);

--
-- Name: catalog_names; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX catalog_names ON public.catalogs USING btree (org_id, lower(name));

--
-- Name: catalogs_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX catalogs_order ON public.catalogs USING btree (org_id, name, id);

--
-- Name: category_names; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX category_names ON public.categories USING btree (org_id, catalog_id, lower(name));

--
-- Name: category_permissions_roles; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX category_permissions_roles ON public.category_permissions USING btree (org_id, category_id, role_id) WHERE (role_id IS NOT NULL);

--
-- Name: category_permissions_users; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX category_permissions_users ON public.category_permissions USING btree (org_id, category_id, user_id) WHERE (user_id IS NOT NULL);

--
-- Name: extension_events_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX extension_events_pending ON public.extension_events USING btree (sequence) WHERE (settled_at IS NULL);

--
-- Name: feedback_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX feedback_active ON public.feedback_threads USING btree (org_id, created_at DESC, id DESC) WHERE (NOT archived);

--
-- Name: feedback_children; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX feedback_children ON public.feedback_messages USING btree (org_id, thread_id, parent_id);

--
-- Name: feedback_message_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX feedback_message_page ON public.feedback_messages USING btree (org_id, thread_id, created_at, id);

--
-- Name: feedback_one_root; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX feedback_one_root ON public.feedback_messages USING btree (org_id, thread_id) WHERE (parent_id IS NULL);

--
-- Name: feedback_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX feedback_page ON public.feedback_threads USING btree (org_id, created_at DESC, id DESC);

--
-- Name: feedback_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX feedback_target ON public.feedback_threads USING btree (org_id, process_id, element_id, created_at DESC, id DESC);

--
-- Name: inventory_definition_layers; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_definition_layers ON public.inventory_definitions USING btree (org_id, layer_id) WHERE (layer_id IS NOT NULL);

--
-- Name: inventory_layer_labels; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_layer_labels ON public.inventory_layers USING btree (org_id, lower(label));

--
-- Name: inventory_list_view_scope; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_list_view_scope ON public.inventory_list_views USING btree (org_id, inventory_id);

--
-- Name: inventory_names; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_names ON public.inventory_definitions USING btree (org_id, lower(name));

--
-- Name: inventory_object_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_object_page ON public.inventory_objects USING btree (org_id, inventory_id, updated_at DESC, id);

--
-- Name: inventory_permissions_roles; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_permissions_roles ON public.inventory_permissions USING btree (org_id, inventory_id, role_id) WHERE (role_id IS NOT NULL);

--
-- Name: inventory_permissions_users; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_permissions_users ON public.inventory_permissions USING btree (org_id, inventory_id, user_id) WHERE (user_id IS NOT NULL);

--
-- Name: inventory_relation_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_relation_target ON public.inventory_relations USING btree (org_id, target_id);

--
-- Name: inventory_source_runs_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_source_runs_recent ON public.inventory_source_runs USING btree (org_id, inventory_id, started_at DESC);

--
-- Name: inventory_sources_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_sources_due ON public.inventory_sources USING btree (next_run_at) WHERE ((schedule <> 'off'::text) OR (requested_at IS NOT NULL));

--
-- Name: modeling_elements_attached; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_attached ON public.modeling_elements USING btree (org_id, document_id, attached_to_id);

--
-- Name: modeling_elements_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_parent ON public.modeling_elements USING btree (org_id, document_id, parent_id);

--
-- Name: modeling_elements_properties; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_properties ON public.modeling_elements USING gin (properties jsonb_path_ops);

--
-- Name: modeling_elements_semantic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_semantic ON public.modeling_elements USING btree (org_id, document_id, semantic_type, id);

--
-- Name: modeling_elements_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_source ON public.modeling_elements USING btree (org_id, document_id, source_id);

--
-- Name: modeling_elements_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_target ON public.modeling_elements USING btree (org_id, document_id, target_id);

--
-- Name: modeling_elements_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_elements_type ON public.modeling_elements USING btree (org_id, document_id, type, id);

--
-- Name: modeling_links_object_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_links_object_target ON public.modeling_process_links USING btree (org_id, target_object_id) WHERE (target_object_id IS NOT NULL);

--
-- Name: modeling_links_process_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_links_process_target ON public.modeling_process_links USING btree (org_id, target_process_id) WHERE (target_process_id IS NOT NULL);

--
-- Name: modeling_locks_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_locks_expiry ON public.modeling_locks USING btree (org_id, expires_at);

--
-- Name: modeling_sessions_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_sessions_expiry ON public.modeling_sessions USING btree (org_id, document_id, expires_at);

--
-- Name: modeling_sessions_tenant_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX modeling_sessions_tenant_expiry ON public.modeling_sessions USING btree (org_id, expires_at);

--
-- Name: notification_reads_users; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notification_reads_users ON public.notification_reads USING btree (user_id);

--
-- Name: notifications_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_recent ON public.notifications USING btree (created_at DESC);

--
-- Name: notifications_recipients; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_recipients ON public.notifications USING btree (recipient_id) WHERE (recipient_id IS NOT NULL);

--
-- Name: notifications_subjects; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX notifications_subjects ON public.notifications USING btree (org_id, kind, subject, recipient_id) NULLS NOT DISTINCT;

--
-- Name: odata_feed_tokens_member; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX odata_feed_tokens_member ON public.odata_feed_tokens USING btree (org_id, user_id);

--
-- Name: permissions_roles; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX permissions_roles ON public.catalog_permissions USING btree (org_id, catalog_id, role_id) WHERE (role_id IS NOT NULL);

--
-- Name: permissions_users; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX permissions_users ON public.catalog_permissions USING btree (org_id, catalog_id, user_id) WHERE (user_id IS NOT NULL);

--
-- Name: process_catalog; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX process_catalog ON public.processes USING btree (org_id, catalog_id, updated_at DESC);

--
-- Name: process_permissions_roles; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX process_permissions_roles ON public.process_permissions USING btree (org_id, process_id, role_id) WHERE (role_id IS NOT NULL);

--
-- Name: process_permissions_users; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX process_permissions_users ON public.process_permissions USING btree (org_id, process_id, user_id) WHERE (user_id IS NOT NULL);

--
-- Name: process_versions_publication; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX process_versions_publication ON public.process_versions USING btree (org_id, process_id) WHERE (status = 'published'::text);

--
-- Name: processes_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX processes_parent ON public.processes USING btree (org_id, parent_id) WHERE (parent_id IS NOT NULL);

--
-- Name: access_roles access_role_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER access_role_guard BEFORE UPDATE ON public.access_roles FOR EACH ROW EXECUTE FUNCTION public.scalengi_access_role_guard();

--
-- Name: memberships membership_access; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER membership_access BEFORE INSERT OR UPDATE OF role, access_role_id ON public.memberships FOR EACH ROW EXECUTE FUNCTION public.scalengi_membership_access();

--
-- Name: memberships membership_first_noted; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER membership_first_noted AFTER INSERT ON public.memberships FOR EACH ROW EXECUTE FUNCTION public.scalengi_note_first_membership();

--
-- Name: organizations organization_access_roles; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER organization_access_roles AFTER INSERT ON public.organizations FOR EACH ROW EXECUTE FUNCTION public.scalengi_seed_organization_roles();

--
-- Name: access_role_permissions access_role_permissions_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_role_permissions
    ADD CONSTRAINT access_role_permissions_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.access_roles(org_id, id) ON DELETE CASCADE;

--
-- Name: access_roles access_roles_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_roles
    ADD CONSTRAINT access_roles_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: audit_events audit_events_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.accounts(id);

--
-- Name: audit_events audit_events_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id);

--
-- Name: business_roles business_roles_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_roles
    ADD CONSTRAINT business_roles_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id);

--
-- Name: business_roles business_roles_org_id_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_roles
    ADD CONSTRAINT business_roles_org_id_parent_id_fkey FOREIGN KEY (org_id, parent_id) REFERENCES public.business_roles(org_id, id);

--
-- Name: catalog_permissions catalog_permissions_org_id_catalog_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_permissions
    ADD CONSTRAINT catalog_permissions_org_id_catalog_id_fkey FOREIGN KEY (org_id, catalog_id) REFERENCES public.catalogs(org_id, id) ON DELETE CASCADE;

--
-- Name: catalog_permissions catalog_permissions_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_permissions
    ADD CONSTRAINT catalog_permissions_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.business_roles(org_id, id) ON DELETE CASCADE;

--
-- Name: catalog_permissions catalog_permissions_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_permissions
    ADD CONSTRAINT catalog_permissions_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: catalog_validation catalog_validation_org_id_catalog_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_validation
    ADD CONSTRAINT catalog_validation_org_id_catalog_id_fkey FOREIGN KEY (org_id, catalog_id) REFERENCES public.catalogs(org_id, id) ON DELETE CASCADE;

--
-- Name: catalogs catalogs_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalogs
    ADD CONSTRAINT catalogs_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id);

--
-- Name: catalogs catalogs_org_id_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalogs
    ADD CONSTRAINT catalogs_org_id_owner_id_fkey FOREIGN KEY (org_id, owner_id) REFERENCES public.memberships(org_id, user_id);

--
-- Name: categories categories_org_id_catalog_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_org_id_catalog_id_fkey FOREIGN KEY (org_id, catalog_id) REFERENCES public.catalogs(org_id, id) ON DELETE CASCADE;

--
-- Name: category_permissions category_permissions_org_id_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_permissions
    ADD CONSTRAINT category_permissions_org_id_category_id_fkey FOREIGN KEY (org_id, category_id) REFERENCES public.categories(org_id, id) ON DELETE CASCADE;

--
-- Name: category_permissions category_permissions_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_permissions
    ADD CONSTRAINT category_permissions_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.business_roles(org_id, id) ON DELETE CASCADE;

--
-- Name: category_permissions category_permissions_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_permissions
    ADD CONSTRAINT category_permissions_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: category_validation category_validation_org_id_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_validation
    ADD CONSTRAINT category_validation_org_id_category_id_fkey FOREIGN KEY (org_id, category_id) REFERENCES public.categories(org_id, id) ON DELETE CASCADE;

--
-- Name: extension_events extension_events_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extension_events
    ADD CONSTRAINT extension_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.accounts(id);

--
-- Name: extension_events extension_events_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extension_events
    ADD CONSTRAINT extension_events_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: favorites favorites_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT favorites_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: favorites favorites_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT favorites_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: feedback_messages feedback_messages_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.accounts(id) ON DELETE SET NULL;

--
-- Name: feedback_messages feedback_messages_org_id_thread_id_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_org_id_thread_id_parent_id_fkey FOREIGN KEY (org_id, thread_id, parent_id) REFERENCES public.feedback_messages(org_id, thread_id, id);

--
-- Name: feedback_messages feedback_messages_org_id_thread_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_messages
    ADD CONSTRAINT feedback_messages_org_id_thread_id_process_id_fkey FOREIGN KEY (org_id, thread_id, process_id) REFERENCES public.feedback_threads(org_id, id, process_id) ON DELETE CASCADE;

--
-- Name: feedback_requests feedback_requests_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_requests
    ADD CONSTRAINT feedback_requests_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: feedback_threads feedback_root; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_threads
    ADD CONSTRAINT feedback_root FOREIGN KEY (org_id, id) REFERENCES public.feedback_messages(org_id, id) DEFERRABLE INITIALLY DEFERRED;

--
-- Name: feedback_threads feedback_threads_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_threads
    ADD CONSTRAINT feedback_threads_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: feedback_votes feedback_votes_org_id_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_votes
    ADD CONSTRAINT feedback_votes_org_id_message_id_fkey FOREIGN KEY (org_id, message_id) REFERENCES public.feedback_messages(org_id, id) ON DELETE CASCADE;

--
-- Name: feedback_votes feedback_votes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feedback_votes
    ADD CONSTRAINT feedback_votes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.accounts(id) ON DELETE CASCADE;

--
-- Name: instance_sso_provisioning instance_sso_provisioning_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instance_sso_provisioning
    ADD CONSTRAINT instance_sso_provisioning_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: inventory_definitions inventory_definition_layer; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_definitions
    ADD CONSTRAINT inventory_definition_layer FOREIGN KEY (org_id, layer_id) REFERENCES public.inventory_layers(org_id, id) ON DELETE SET NULL (layer_id);

--
-- Name: inventory_definitions inventory_definitions_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_definitions
    ADD CONSTRAINT inventory_definitions_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id);

--
-- Name: inventory_layers inventory_layers_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_layers
    ADD CONSTRAINT inventory_layers_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: inventory_list_views inventory_list_views_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_list_views
    ADD CONSTRAINT inventory_list_views_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id) ON DELETE CASCADE;

--
-- Name: inventory_list_views inventory_list_views_org_id_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_list_views
    ADD CONSTRAINT inventory_list_views_org_id_owner_id_fkey FOREIGN KEY (org_id, owner_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: inventory_objects inventory_objects_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_objects
    ADD CONSTRAINT inventory_objects_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id);

--
-- Name: inventory_permissions inventory_permissions_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_permissions
    ADD CONSTRAINT inventory_permissions_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id) ON DELETE CASCADE;

--
-- Name: inventory_permissions inventory_permissions_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_permissions
    ADD CONSTRAINT inventory_permissions_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.business_roles(org_id, id) ON DELETE CASCADE;

--
-- Name: inventory_permissions inventory_permissions_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_permissions
    ADD CONSTRAINT inventory_permissions_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: inventory_relation_types inventory_relation_types_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relation_types
    ADD CONSTRAINT inventory_relation_types_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id);

--
-- Name: inventory_relation_types inventory_relation_types_org_id_target_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relation_types
    ADD CONSTRAINT inventory_relation_types_org_id_target_inventory_id_fkey FOREIGN KEY (org_id, target_inventory_id) REFERENCES public.inventory_definitions(org_id, id);

--
-- Name: inventory_relations inventory_relations_org_id_inventory_id_attribute_id_targe_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relations
    ADD CONSTRAINT inventory_relations_org_id_inventory_id_attribute_id_targe_fkey FOREIGN KEY (org_id, inventory_id, attribute_id, target_inventory_id) REFERENCES public.inventory_relation_types(org_id, inventory_id, attribute_id, target_inventory_id);

--
-- Name: inventory_relations inventory_relations_org_id_inventory_id_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relations
    ADD CONSTRAINT inventory_relations_org_id_inventory_id_source_id_fkey FOREIGN KEY (org_id, inventory_id, source_id) REFERENCES public.inventory_objects(org_id, inventory_id, id);

--
-- Name: inventory_relations inventory_relations_org_id_target_inventory_id_target_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_relations
    ADD CONSTRAINT inventory_relations_org_id_target_inventory_id_target_id_fkey FOREIGN KEY (org_id, target_inventory_id, target_id) REFERENCES public.inventory_objects(org_id, inventory_id, id);

--
-- Name: inventory_source_objects inventory_source_objects_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_source_objects
    ADD CONSTRAINT inventory_source_objects_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_sources(org_id, inventory_id) ON DELETE CASCADE;

--
-- Name: inventory_source_objects inventory_source_objects_org_id_inventory_id_object_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_source_objects
    ADD CONSTRAINT inventory_source_objects_org_id_inventory_id_object_id_fkey FOREIGN KEY (org_id, inventory_id, object_id) REFERENCES public.inventory_objects(org_id, inventory_id, id) ON DELETE CASCADE;

--
-- Name: inventory_source_runs inventory_source_runs_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_source_runs
    ADD CONSTRAINT inventory_source_runs_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_sources(org_id, inventory_id) ON DELETE CASCADE;

--
-- Name: inventory_sources inventory_sources_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_sources
    ADD CONSTRAINT inventory_sources_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id) ON DELETE CASCADE;

--
-- Name: memberships membership_access_role; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT membership_access_role FOREIGN KEY (org_id, access_role_id) REFERENCES public.access_roles(org_id, id);

--
-- Name: memberships memberships_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id);

--
-- Name: memberships memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.accounts(id);

--
-- Name: modeling_commits modeling_commits_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_commits
    ADD CONSTRAINT modeling_commits_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.accounts(id);

--
-- Name: modeling_commits modeling_commits_org_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_commits
    ADD CONSTRAINT modeling_commits_org_id_document_id_fkey FOREIGN KEY (org_id, document_id) REFERENCES public.modeling_documents(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_documents modeling_documents_org_id_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_documents
    ADD CONSTRAINT modeling_documents_org_id_id_fkey FOREIGN KEY (org_id, id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_elements modeling_elements_attached_host; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_attached_host FOREIGN KEY (org_id, document_id, attached_to_id, node_kind) REFERENCES public.modeling_elements(org_id, document_id, id, kind) DEFERRABLE INITIALLY DEFERRED;

--
-- Name: modeling_elements modeling_elements_org_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_org_id_document_id_fkey FOREIGN KEY (org_id, document_id) REFERENCES public.modeling_documents(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_elements modeling_elements_org_id_document_id_parent_id_node_kind_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_org_id_document_id_parent_id_node_kind_fkey FOREIGN KEY (org_id, document_id, parent_id, node_kind) REFERENCES public.modeling_elements(org_id, document_id, id, kind) DEFERRABLE INITIALLY DEFERRED;

--
-- Name: modeling_elements modeling_elements_org_id_document_id_source_id_node_kind_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_org_id_document_id_source_id_node_kind_fkey FOREIGN KEY (org_id, document_id, source_id, node_kind) REFERENCES public.modeling_elements(org_id, document_id, id, kind) DEFERRABLE INITIALLY DEFERRED;

--
-- Name: modeling_elements modeling_elements_org_id_document_id_target_id_node_kind_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_elements
    ADD CONSTRAINT modeling_elements_org_id_document_id_target_id_node_kind_fkey FOREIGN KEY (org_id, document_id, target_id, node_kind) REFERENCES public.modeling_elements(org_id, document_id, id, kind) DEFERRABLE INITIALLY DEFERRED;

--
-- Name: modeling_link_heads modeling_link_heads_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_link_heads
    ADD CONSTRAINT modeling_link_heads_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_locks modeling_locks_org_id_document_id_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_locks
    ADD CONSTRAINT modeling_locks_org_id_document_id_session_id_fkey FOREIGN KEY (org_id, document_id, session_id) REFERENCES public.modeling_sessions(org_id, document_id, id) ON DELETE CASCADE;

--
-- Name: modeling_process_links modeling_process_links_org_id_process_id_element_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_process_links
    ADD CONSTRAINT modeling_process_links_org_id_process_id_element_id_fkey FOREIGN KEY (org_id, process_id, element_id) REFERENCES public.modeling_elements(org_id, document_id, id) ON DELETE CASCADE;

--
-- Name: modeling_process_links modeling_process_links_org_id_target_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_process_links
    ADD CONSTRAINT modeling_process_links_org_id_target_process_id_fkey FOREIGN KEY (org_id, target_process_id) REFERENCES public.processes(org_id, id);

--
-- Name: modeling_process_links modeling_process_links_target_object_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_process_links
    ADD CONSTRAINT modeling_process_links_target_object_fkey FOREIGN KEY (org_id, target_object_id) REFERENCES public.inventory_objects(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_responsibilities modeling_responsibilities_org_id_process_id_element_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_responsibilities
    ADD CONSTRAINT modeling_responsibilities_org_id_process_id_element_id_fkey FOREIGN KEY (org_id, process_id, element_id) REFERENCES public.modeling_elements(org_id, document_id, id) ON DELETE CASCADE;

--
-- Name: modeling_responsibilities modeling_responsibilities_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_responsibilities
    ADD CONSTRAINT modeling_responsibilities_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.business_roles(org_id, id);

--
-- Name: modeling_responsibilities modeling_responsibilities_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_responsibilities
    ADD CONSTRAINT modeling_responsibilities_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id);

--
-- Name: modeling_responsibility_heads modeling_responsibility_heads_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_responsibility_heads
    ADD CONSTRAINT modeling_responsibility_heads_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_sessions modeling_sessions_org_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_sessions
    ADD CONSTRAINT modeling_sessions_org_id_document_id_fkey FOREIGN KEY (org_id, document_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: modeling_sessions modeling_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modeling_sessions
    ADD CONSTRAINT modeling_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.accounts(id);

--
-- Name: notification_reads notification_reads_notification_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_reads
    ADD CONSTRAINT notification_reads_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES public.notifications(id) ON DELETE CASCADE;

--
-- Name: notification_reads notification_reads_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_reads
    ADD CONSTRAINT notification_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.accounts(id) ON DELETE CASCADE;

--
-- Name: notifications notifications_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: notifications notifications_recipient_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_recipient_id_fkey FOREIGN KEY (recipient_id) REFERENCES public.accounts(id) ON DELETE CASCADE;

--
-- Name: odata_feed_tokens odata_feed_tokens_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.odata_feed_tokens
    ADD CONSTRAINT odata_feed_tokens_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: organization_branding organization_branding_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_branding
    ADD CONSTRAINT organization_branding_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: organizations organizations_creator_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public.accounts(id);

--
-- Name: process_imports process_imports_org_id_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_imports
    ADD CONSTRAINT process_imports_org_id_actor_id_fkey FOREIGN KEY (org_id, actor_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: process_imports process_imports_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_imports
    ADD CONSTRAINT process_imports_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: process_permissions process_permissions_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_permissions
    ADD CONSTRAINT process_permissions_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id) ON DELETE CASCADE;

--
-- Name: process_permissions process_permissions_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_permissions
    ADD CONSTRAINT process_permissions_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.business_roles(org_id, id) ON DELETE CASCADE;

--
-- Name: process_permissions process_permissions_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_permissions
    ADD CONSTRAINT process_permissions_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: process_public_shares process_public_shares_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_public_shares
    ADD CONSTRAINT process_public_shares_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.accounts(id);

--
-- Name: process_public_shares process_public_shares_org_id_process_id_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_public_shares
    ADD CONSTRAINT process_public_shares_org_id_process_id_version_id_fkey FOREIGN KEY (org_id, process_id, version_id) REFERENCES public.process_versions(org_id, process_id, id);

--
-- Name: process_review_decisions process_review_decisions_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_review_decisions
    ADD CONSTRAINT process_review_decisions_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.accounts(id);

--
-- Name: process_review_decisions process_review_decisions_org_id_process_id_version_id_roun_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_review_decisions
    ADD CONSTRAINT process_review_decisions_org_id_process_id_version_id_roun_fkey FOREIGN KEY (org_id, process_id, version_id, round) REFERENCES public.process_reviews(org_id, process_id, version_id, round);

--
-- Name: process_reviews process_reviews_org_id_process_id_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_reviews
    ADD CONSTRAINT process_reviews_org_id_process_id_version_id_fkey FOREIGN KEY (org_id, process_id, version_id) REFERENCES public.process_versions(org_id, process_id, id);

--
-- Name: process_reviews process_reviews_submitted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_reviews
    ADD CONSTRAINT process_reviews_submitted_by_fkey FOREIGN KEY (submitted_by) REFERENCES public.accounts(id);

--
-- Name: process_version_events process_version_events_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_events
    ADD CONSTRAINT process_version_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.accounts(id);

--
-- Name: process_version_events process_version_events_org_id_process_id_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_events
    ADD CONSTRAINT process_version_events_org_id_process_id_version_id_fkey FOREIGN KEY (org_id, process_id, version_id) REFERENCES public.process_versions(org_id, process_id, id);

--
-- Name: process_version_restores process_version_restores_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_restores
    ADD CONSTRAINT process_version_restores_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.accounts(id);

--
-- Name: process_version_restores process_version_restores_org_id_process_id_backup_version__fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_restores
    ADD CONSTRAINT process_version_restores_org_id_process_id_backup_version__fkey FOREIGN KEY (org_id, process_id, backup_version_id) REFERENCES public.process_versions(org_id, process_id, id);

--
-- Name: process_version_restores process_version_restores_org_id_process_id_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_version_restores
    ADD CONSTRAINT process_version_restores_org_id_process_id_version_id_fkey FOREIGN KEY (org_id, process_id, version_id) REFERENCES public.process_versions(org_id, process_id, id);

--
-- Name: process_versions process_versions_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_versions
    ADD CONSTRAINT process_versions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.accounts(id);

--
-- Name: process_versions process_versions_org_id_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_versions
    ADD CONSTRAINT process_versions_org_id_process_id_fkey FOREIGN KEY (org_id, process_id) REFERENCES public.processes(org_id, id);

--
-- Name: processes processes_org_id_catalog_id_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processes
    ADD CONSTRAINT processes_org_id_catalog_id_category_id_fkey FOREIGN KEY (org_id, catalog_id, category_id) REFERENCES public.categories(org_id, catalog_id, id);

--
-- Name: processes processes_org_id_catalog_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processes
    ADD CONSTRAINT processes_org_id_catalog_id_fkey FOREIGN KEY (org_id, catalog_id) REFERENCES public.catalogs(org_id, id);

--
-- Name: processes processes_org_id_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processes
    ADD CONSTRAINT processes_org_id_owner_id_fkey FOREIGN KEY (org_id, owner_id) REFERENCES public.memberships(org_id, user_id);

--
-- Name: processes processes_parent_same_catalog; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processes
    ADD CONSTRAINT processes_parent_same_catalog FOREIGN KEY (org_id, catalog_id, parent_id) REFERENCES public.processes(org_id, catalog_id, id);

--
-- Name: role_members role_members_org_id_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_members
    ADD CONSTRAINT role_members_org_id_role_id_fkey FOREIGN KEY (org_id, role_id) REFERENCES public.business_roles(org_id, id) ON DELETE CASCADE;

--
-- Name: role_members role_members_org_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_members
    ADD CONSTRAINT role_members_org_id_user_id_fkey FOREIGN KEY (org_id, user_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: saved_reports saved_reports_org_id_inventory_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_reports
    ADD CONSTRAINT saved_reports_org_id_inventory_id_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id);

--
-- Name: saved_reports saved_reports_org_id_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_reports
    ADD CONSTRAINT saved_reports_org_id_owner_id_fkey FOREIGN KEY (org_id, owner_id) REFERENCES public.memberships(org_id, user_id) ON DELETE CASCADE;

--
-- Name: access_role_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.access_role_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: access_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.access_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: accounts account_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY account_scope ON public.accounts USING (((id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid) OR (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.user_id = accounts.id) AND (m.org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)))))) WITH CHECK ((id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;

--
-- Name: business_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.business_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: catalog_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.catalog_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: catalog_validation; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.catalog_validation ENABLE ROW LEVEL SECURITY;

--
-- Name: catalogs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.catalogs ENABLE ROW LEVEL SECURITY;

--
-- Name: categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

--
-- Name: category_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.category_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: category_validation; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.category_validation ENABLE ROW LEVEL SECURITY;

--
-- Name: extension_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.extension_events ENABLE ROW LEVEL SECURITY;

--
-- Name: extension_events extension_events_delivery_reader; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY extension_events_delivery_reader ON public.extension_events FOR SELECT USING ((current_setting('app.delivery'::text, true) = 'extension-events'::text));

--
-- Name: extension_events extension_events_delivery_settler; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY extension_events_delivery_settler ON public.extension_events FOR UPDATE USING (((current_setting('app.delivery'::text, true) = 'extension-events'::text) AND (settled_at IS NULL))) WITH CHECK ((current_setting('app.delivery'::text, true) = 'extension-events'::text));

--
-- Name: extension_events extension_events_writer; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY extension_events_writer ON public.extension_events FOR INSERT WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (actor_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = extension_events.org_id) AND (m.user_id = extension_events.actor_id))))));

--
-- Name: favorites; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.favorites ENABLE ROW LEVEL SECURITY;

--
-- Name: odata_feed_tokens feed_token_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feed_token_delete ON public.odata_feed_tokens FOR DELETE USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)));

--
-- Name: odata_feed_tokens feed_token_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feed_token_insert ON public.odata_feed_tokens FOR INSERT WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)));

--
-- Name: odata_feed_tokens feed_token_members_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feed_token_members_read ON public.odata_feed_tokens FOR SELECT USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND public.scalengi_actor_can('members.manage'::text)));

--
-- Name: odata_feed_tokens feed_token_members_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feed_token_members_update ON public.odata_feed_tokens FOR UPDATE USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND public.scalengi_actor_can('members.manage'::text))) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: odata_feed_tokens feed_token_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feed_token_read ON public.odata_feed_tokens FOR SELECT USING ((((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)) OR (token_hash = current_setting('app.feed_token_hash'::text, true))));

--
-- Name: odata_feed_tokens feed_token_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feed_token_update ON public.odata_feed_tokens FOR UPDATE USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)));

--
-- Name: feedback_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback_messages feedback_process; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_process ON public.feedback_messages AS RESTRICTIVE USING ((process_id IN ( SELECT scalengi_process_feedback_context.process_id
   FROM public.scalengi_process_feedback_context
  WHERE (scalengi_process_feedback_context.org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid))));

--
-- Name: feedback_requests feedback_process; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_process ON public.feedback_requests AS RESTRICTIVE USING ((process_id IN ( SELECT scalengi_process_feedback_context.process_id
   FROM public.scalengi_process_feedback_context
  WHERE (scalengi_process_feedback_context.org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid))));

--
-- Name: feedback_threads feedback_process; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_process ON public.feedback_threads AS RESTRICTIVE USING ((process_id IN ( SELECT scalengi_process_feedback_context.process_id
   FROM public.scalengi_process_feedback_context
  WHERE (scalengi_process_feedback_context.org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid))));

--
-- Name: feedback_votes feedback_process; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_process ON public.feedback_votes AS RESTRICTIVE USING ((EXISTS ( SELECT 1
   FROM public.feedback_messages m
  WHERE ((m.org_id = feedback_votes.org_id) AND (m.id = feedback_votes.message_id)))));

--
-- Name: feedback_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback_messages feedback_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_tenant ON public.feedback_messages USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_messages.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_messages.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: feedback_requests feedback_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_tenant ON public.feedback_requests USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_requests.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_requests.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: feedback_threads feedback_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_tenant ON public.feedback_threads USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_threads.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_threads.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: feedback_votes feedback_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feedback_tenant ON public.feedback_votes USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_votes.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = feedback_votes.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: feedback_threads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_threads ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback_votes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feedback_votes ENABLE ROW LEVEL SECURITY;

--
-- Name: instance_sso_provisioning; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instance_sso_provisioning ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_definitions inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_definitions AS RESTRICTIVE USING (((NOT restricted) OR (public.scalengi_inventory_grant(org_id, id) IS NOT NULL))) WITH CHECK (((NOT restricted) OR (public.scalengi_inventory_grant(org_id, id) IS NOT NULL)));

--
-- Name: inventory_list_views inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_list_views AS RESTRICTIVE USING ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_list_views.org_id) AND (d.id = inventory_list_views.inventory_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_list_views.org_id) AND (d.id = inventory_list_views.inventory_id)))));

--
-- Name: inventory_objects inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_objects AS RESTRICTIVE USING ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_objects.org_id) AND (d.id = inventory_objects.inventory_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_objects.org_id) AND (d.id = inventory_objects.inventory_id)))));

--
-- Name: inventory_relation_types inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_relation_types AS RESTRICTIVE USING ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_relation_types.org_id) AND (d.id = inventory_relation_types.inventory_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_relation_types.org_id) AND (d.id = inventory_relation_types.inventory_id)))));

--
-- Name: inventory_relations inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_relations AS RESTRICTIVE USING ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_relations.org_id) AND (d.id = inventory_relations.inventory_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_relations.org_id) AND (d.id = inventory_relations.inventory_id)))));

--
-- Name: inventory_source_objects inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_source_objects AS RESTRICTIVE USING ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_source_objects.org_id) AND (d.id = inventory_source_objects.inventory_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_source_objects.org_id) AND (d.id = inventory_source_objects.inventory_id)))));

--
-- Name: inventory_source_runs inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_source_runs AS RESTRICTIVE USING (((current_setting('app.delivery'::text, true) = 'inventory-sources'::text) OR (EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_source_runs.org_id) AND (d.id = inventory_source_runs.inventory_id)))))) WITH CHECK (((current_setting('app.delivery'::text, true) = 'inventory-sources'::text) OR (EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_source_runs.org_id) AND (d.id = inventory_source_runs.inventory_id))))));

--
-- Name: inventory_sources inventory_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_access ON public.inventory_sources AS RESTRICTIVE USING (((current_setting('app.delivery'::text, true) = 'inventory-sources'::text) OR (EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_sources.org_id) AND (d.id = inventory_sources.inventory_id)))))) WITH CHECK (((current_setting('app.delivery'::text, true) = 'inventory-sources'::text) OR (EXISTS ( SELECT 1
   FROM public.inventory_definitions d
  WHERE ((d.org_id = inventory_sources.org_id) AND (d.id = inventory_sources.inventory_id))))));

--
-- Name: inventory_definitions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_definitions ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_layers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_layers ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_list_views; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_list_views ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_objects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_objects ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_relation_types; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_relation_types ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_relations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_relations ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_source_objects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_source_objects ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_source_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_source_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_source_runs inventory_source_scheduler; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_source_scheduler ON public.inventory_source_runs USING ((current_setting('app.delivery'::text, true) = 'inventory-sources'::text)) WITH CHECK ((current_setting('app.delivery'::text, true) = 'inventory-sources'::text));

--
-- Name: inventory_sources inventory_source_scheduler; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_source_scheduler ON public.inventory_sources FOR SELECT USING ((current_setting('app.delivery'::text, true) = 'inventory-sources'::text));

--
-- Name: inventory_sources inventory_source_scheduler_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_source_scheduler_update ON public.inventory_sources FOR UPDATE USING ((current_setting('app.delivery'::text, true) = 'inventory-sources'::text)) WITH CHECK ((current_setting('app.delivery'::text, true) = 'inventory-sources'::text));

--
-- Name: inventory_sources; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_sources ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_list_views list_view_creator; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_view_creator ON public.inventory_list_views AS RESTRICTIVE FOR INSERT WITH CHECK ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: inventory_list_views list_view_deleter; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_view_deleter ON public.inventory_list_views AS RESTRICTIVE FOR DELETE USING ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: inventory_list_views list_view_reader; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_view_reader ON public.inventory_list_views AS RESTRICTIVE FOR SELECT USING (((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid) OR (visibility = 'organization'::text)));

--
-- Name: inventory_list_views list_view_writer; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_view_writer ON public.inventory_list_views AS RESTRICTIVE FOR UPDATE USING ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)) WITH CHECK ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: memberships membership_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY membership_scope ON public.memberships USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) OR (user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: memberships; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_commits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_commits ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_documents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_documents ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_elements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_elements ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_link_heads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_link_heads ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_locks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_locks ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_process_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_process_links ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_responsibilities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_responsibilities ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_responsibility_heads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_responsibility_heads ENABLE ROW LEVEL SECURITY;

--
-- Name: modeling_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.modeling_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_reads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notification_reads ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_reads notification_reads_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_reads_owner ON public.notification_reads USING ((user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)) WITH CHECK (((user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.notifications n
  WHERE (n.id = notification_reads.notification_id)))));

--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: notifications notifications_personal; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_personal ON public.notifications FOR INSERT WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (recipient_id IS NOT NULL) AND (kind ~~ 'review.%'::text) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = notifications.org_id) AND (m.user_id = notifications.recipient_id))))));

--
-- Name: notifications notifications_publisher; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_publisher ON public.notifications FOR INSERT WITH CHECK (((current_setting('app.delivery'::text, true) = 'notifications'::text) AND (org_id IS NULL)));

--
-- Name: notifications notifications_publisher_reader; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_publisher_reader ON public.notifications FOR SELECT USING (((current_setting('app.delivery'::text, true) = 'notifications'::text) AND (org_id IS NULL)));

--
-- Name: notifications notifications_reader; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_reader ON public.notifications FOR SELECT USING ((((org_id IS NULL) OR (org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) AND ((recipient_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid) OR ((recipient_id IS NULL) AND (EXISTS ( SELECT 1
   FROM public.scalengi_actor_access() a(governance, access_role_id, system_key, permissions)
  WHERE ((a.governance = ANY (ARRAY['owner'::text, 'admin'::text])) OR (notifications.permission = ANY (a.permissions)))))))));

--
-- Name: odata_feed_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.odata_feed_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: organization_branding; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.organization_branding ENABLE ROW LEVEL SECURITY;

--
-- Name: organizations organization_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY organization_scope ON public.organizations USING (((id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) OR (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = organizations.id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK ((id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: organizations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;

--
-- Name: process_imports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_imports ENABLE ROW LEVEL SECURITY;

--
-- Name: process_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: process_public_shares; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_public_shares ENABLE ROW LEVEL SECURITY;

--
-- Name: process_review_decisions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_review_decisions ENABLE ROW LEVEL SECURITY;

--
-- Name: process_reviews; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_reviews ENABLE ROW LEVEL SECURITY;

--
-- Name: process_version_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_version_events ENABLE ROW LEVEL SECURITY;

--
-- Name: process_version_restores; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_version_restores ENABLE ROW LEVEL SECURITY;

--
-- Name: process_versions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.process_versions ENABLE ROW LEVEL SECURITY;

--
-- Name: processes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.processes ENABLE ROW LEVEL SECURITY;

--
-- Name: saved_reports recipe_creator; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY recipe_creator ON public.saved_reports AS RESTRICTIVE FOR INSERT WITH CHECK ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: saved_reports recipe_deleter; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY recipe_deleter ON public.saved_reports AS RESTRICTIVE FOR DELETE USING ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: saved_reports recipe_reader; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY recipe_reader ON public.saved_reports AS RESTRICTIVE FOR SELECT USING (((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid) OR (visibility = 'organization'::text)));

--
-- Name: saved_reports recipe_writer; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY recipe_writer ON public.saved_reports AS RESTRICTIVE FOR UPDATE USING ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)) WITH CHECK ((owner_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid));

--
-- Name: role_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.role_members ENABLE ROW LEVEL SECURITY;

--
-- Name: saved_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.saved_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: process_public_shares share_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY share_insert ON public.process_public_shares FOR INSERT WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_public_shares share_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY share_read ON public.process_public_shares FOR SELECT USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) OR (token_hash = current_setting('app.public_token_hash'::text, true))));

--
-- Name: process_public_shares share_revoke; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY share_revoke ON public.process_public_shares FOR UPDATE USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: instance_sso_provisioning sso_provisioning_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sso_provisioning_read ON public.instance_sso_provisioning FOR SELECT USING (true);

--
-- Name: access_role_permissions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.access_role_permissions USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = access_role_permissions.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = access_role_permissions.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: access_roles tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.access_roles USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = access_roles.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = access_roles.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: audit_events tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.audit_events USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: business_roles tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.business_roles USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: catalog_permissions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.catalog_permissions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: catalog_validation tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.catalog_validation USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: catalogs tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.catalogs USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: categories tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.categories USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: category_permissions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.category_permissions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: category_validation tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.category_validation USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: favorites tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.favorites USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: inventory_definitions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_definitions USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_definitions.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_definitions.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: inventory_layers tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_layers USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_layers.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_layers.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: inventory_list_views tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_list_views USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_list_views.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_list_views.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: inventory_objects tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_objects USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_objects.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_objects.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: inventory_permissions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_permissions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: inventory_relation_types tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_relation_types USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_relation_types.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_relation_types.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: inventory_relations tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_relations USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_relations.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = inventory_relations.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: inventory_source_objects tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_source_objects USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: inventory_source_runs tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_source_runs USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: inventory_sources tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.inventory_sources USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_commits tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_commits USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_documents tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_documents USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_elements tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_elements USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_link_heads tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_link_heads USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_locks tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_locks USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_process_links tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_process_links USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_responsibilities tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_responsibilities USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_responsibility_heads tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_responsibility_heads USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: modeling_sessions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.modeling_sessions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: organization_branding tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.organization_branding USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_imports tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_imports USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_permissions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_permissions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_review_decisions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_review_decisions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_reviews tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_reviews USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_version_events tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_version_events USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_version_restores tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_version_restores USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: process_versions tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.process_versions USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: processes tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.processes USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: role_members tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.role_members USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));

--
-- Name: saved_reports tenant_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_scope ON public.saved_reports USING (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = saved_reports.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid)))))) WITH CHECK (((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.org_id = saved_reports.org_id) AND (m.user_id = (NULLIF(current_setting('app.user_id'::text, true), ''::text))::uuid))))));

--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO scalengi_app;

--
-- Name: FUNCTION account_id_for_email(target_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.account_id_for_email(target_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.account_id_for_email(target_email text) TO scalengi_app;

--
-- Name: FUNCTION audit_resource_name(org uuid, resource uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.audit_resource_name(org uuid, resource uuid) TO scalengi_app;

--
-- Name: FUNCTION purge_audit_events(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.purge_audit_events() FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_audit_events() TO scalengi_app;

--
-- Name: FUNCTION scalengi_actor_can(permission text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_actor_can(permission text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_actor_can(permission text) TO scalengi_app;

--
-- Name: FUNCTION scalengi_attachable_account(target_email text, organization uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_attachable_account(target_email text, organization uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_attachable_account(target_email text, organization uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_awaits_decision(organization uuid, process uuid, actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_awaits_decision(organization uuid, process uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_awaits_decision(organization uuid, process uuid, actor uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_can_read_catalog(organization uuid, catalog uuid, actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_can_read_catalog(organization uuid, catalog uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_can_read_catalog(organization uuid, catalog uuid, actor uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_can_read_process(organization uuid, process uuid, actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_can_read_process(organization uuid, process uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_can_read_process(organization uuid, process uuid, actor uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_category_right(organization uuid, category uuid, actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_category_right(organization uuid, category uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_category_right(organization uuid, category uuid, actor uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_inventory_grant(organization uuid, inventory uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_inventory_grant(organization uuid, inventory uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_inventory_grant(organization uuid, inventory uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_note_first_membership(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_note_first_membership() FROM PUBLIC;

--
-- Name: FUNCTION scalengi_provision_account(account uuid, account_email text, account_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_provision_account(account uuid, account_email text, account_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_provision_account(account uuid, account_email text, account_name text) TO scalengi_app;

--
-- Name: FUNCTION scalengi_public_branding(designated uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_public_branding(designated uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_public_branding(designated uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_reader_text(organization uuid, process uuid, actor uuid, field text, current text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_reader_text(organization uuid, process uuid, actor uuid, field text, current text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_reader_text(organization uuid, process uuid, actor uuid, field text, current text) TO scalengi_app;

--
-- Name: FUNCTION scalengi_reads_draft(organization uuid, process uuid, actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_reads_draft(organization uuid, process uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_reads_draft(organization uuid, process uuid, actor uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_shown_status(organization uuid, process uuid, actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_shown_status(organization uuid, process uuid, actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_shown_status(organization uuid, process uuid, actor uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_revoke_feed_tokens(account uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_revoke_feed_tokens(account uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_revoke_feed_tokens(account uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_save_sso_provisioning(organization uuid, role uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_save_sso_provisioning(organization uuid, role uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_save_sso_provisioning(organization uuid, role uuid) TO scalengi_app;

--
-- Name: FUNCTION scalengi_seed_access_roles(organization uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_seed_access_roles(organization uuid) FROM PUBLIC;

--
-- Name: FUNCTION scalengi_source_interval(schedule text, every integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_source_interval(schedule text, every integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_source_interval(schedule text, every integer) TO scalengi_app;

--
-- Name: FUNCTION scalengi_sso_attach(designated uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.scalengi_sso_attach(designated uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scalengi_sso_attach(designated uuid) TO scalengi_app;

--
-- Name: TABLE access_role_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.access_role_permissions TO scalengi_app;

--
-- Name: TABLE access_roles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.access_roles TO scalengi_app;

--
-- Name: TABLE accounts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.accounts TO scalengi_app;

--
-- Name: TABLE audit_events; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.audit_events TO scalengi_app;

--
-- Name: SEQUENCE audit_events_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT USAGE ON SEQUENCE public.audit_events_id_seq TO scalengi_app;

--
-- Name: TABLE business_roles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.business_roles TO scalengi_app;

--
-- Name: TABLE catalog_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.catalog_permissions TO scalengi_app;

--
-- Name: TABLE catalog_validation; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.catalog_validation TO scalengi_app;

--
-- Name: TABLE catalogs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.catalogs TO scalengi_app;

--
-- Name: TABLE categories; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.categories TO scalengi_app;

--
-- Name: TABLE category_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.category_permissions TO scalengi_app;

--
-- Name: TABLE category_validation; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.category_validation TO scalengi_app;

--
-- Name: TABLE extension_events; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.extension_events TO scalengi_app;

--
-- Name: COLUMN extension_events.attempts; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(attempts) ON TABLE public.extension_events TO scalengi_app;

--
-- Name: COLUMN extension_events.settled_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(settled_at) ON TABLE public.extension_events TO scalengi_app;

--
-- Name: COLUMN extension_events.outcome; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(outcome) ON TABLE public.extension_events TO scalengi_app;

--
-- Name: TABLE extension_migrations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.extension_migrations TO scalengi_app;

--
-- Name: TABLE favorites; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.favorites TO scalengi_app;

--
-- Name: TABLE feedback_messages; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.feedback_messages TO scalengi_app;

--
-- Name: TABLE feedback_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.feedback_requests TO scalengi_app;

--
-- Name: TABLE feedback_threads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.feedback_threads TO scalengi_app;

--
-- Name: TABLE feedback_votes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.feedback_votes TO scalengi_app;

--
-- Name: TABLE instance_sso_provisioning; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.instance_sso_provisioning TO scalengi_app;

--
-- Name: TABLE inventory_definitions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_definitions TO scalengi_app;

--
-- Name: TABLE inventory_layers; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_layers TO scalengi_app;

--
-- Name: TABLE inventory_list_views; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_list_views TO scalengi_app;

--
-- Name: TABLE inventory_objects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_objects TO scalengi_app;

--
-- Name: TABLE inventory_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_permissions TO scalengi_app;

--
-- Name: TABLE inventory_relation_types; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_relation_types TO scalengi_app;

--
-- Name: TABLE inventory_relations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_relations TO scalengi_app;

--
-- Name: TABLE inventory_source_objects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_source_objects TO scalengi_app;

--
-- Name: TABLE inventory_source_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_source_runs TO scalengi_app;

--
-- Name: TABLE inventory_sources; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.inventory_sources TO scalengi_app;

--
-- Name: TABLE memberships; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.memberships TO scalengi_app;

--
-- Name: TABLE modeling_commits; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.modeling_commits TO scalengi_app;

--
-- Name: TABLE modeling_documents; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.modeling_documents TO scalengi_app;

--
-- Name: TABLE modeling_elements; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.modeling_elements TO scalengi_app;

--
-- Name: TABLE modeling_link_heads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.modeling_link_heads TO scalengi_app;

--
-- Name: TABLE modeling_locks; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.modeling_locks TO scalengi_app;

--
-- Name: TABLE modeling_process_links; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.modeling_process_links TO scalengi_app;

--
-- Name: TABLE modeling_responsibilities; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.modeling_responsibilities TO scalengi_app;

--
-- Name: TABLE modeling_responsibility_heads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.modeling_responsibility_heads TO scalengi_app;

--
-- Name: TABLE modeling_sessions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.modeling_sessions TO scalengi_app;

--
-- Name: TABLE notification_reads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.notification_reads TO scalengi_app;

--
-- Name: TABLE notifications; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.notifications TO scalengi_app;

--
-- Name: TABLE odata_feed_tokens; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.odata_feed_tokens TO scalengi_app;

--
-- Name: COLUMN odata_feed_tokens.revoked_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(revoked_at) ON TABLE public.odata_feed_tokens TO scalengi_app;

--
-- Name: COLUMN odata_feed_tokens.last_used_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(last_used_at) ON TABLE public.odata_feed_tokens TO scalengi_app;

--
-- Name: TABLE organization_branding; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.organization_branding TO scalengi_app;

--
-- Name: TABLE organizations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.organizations TO scalengi_app;

--
-- Name: TABLE process_imports; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_imports TO scalengi_app;

--
-- Name: TABLE process_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.process_permissions TO scalengi_app;

--
-- Name: TABLE process_public_shares; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_public_shares TO scalengi_app;

--
-- Name: COLUMN process_public_shares.revoked_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(revoked_at) ON TABLE public.process_public_shares TO scalengi_app;

--
-- Name: TABLE process_review_decisions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_review_decisions TO scalengi_app;

--
-- Name: TABLE process_reviews; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_reviews TO scalengi_app;

--
-- Name: COLUMN process_reviews.stage; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(stage) ON TABLE public.process_reviews TO scalengi_app;

--
-- Name: TABLE process_version_events; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_version_events TO scalengi_app;

--
-- Name: TABLE process_version_restores; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_version_restores TO scalengi_app;

--
-- Name: TABLE process_versions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.process_versions TO scalengi_app;

--
-- Name: COLUMN process_versions.status; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(status) ON TABLE public.process_versions TO scalengi_app;

--
-- Name: COLUMN process_versions.state_version; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(state_version) ON TABLE public.process_versions TO scalengi_app;

--
-- Name: COLUMN process_versions.updated_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(updated_at) ON TABLE public.process_versions TO scalengi_app;

--
-- Name: TABLE processes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.processes TO scalengi_app;

--
-- Name: TABLE role_members; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.role_members TO scalengi_app;

--
-- Name: TABLE saved_reports; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.saved_reports TO scalengi_app;

--
-- Name: TABLE scalengi_process_feedback_context; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.scalengi_process_feedback_context TO scalengi_app;

--
-- Name: TABLE schema_migrations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.schema_migrations TO scalengi_app;


INSERT INTO public.schema_migrations(version) VALUES ('001');
COMMIT;
