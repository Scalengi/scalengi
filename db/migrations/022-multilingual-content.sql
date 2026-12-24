-- Names and texts entered in several languages (backlog #25, ADR 0057).
-- Off by default. The text already stored stays the reference; a translation is kept beside
-- it, in the row it translates, so it follows its rights, its version and its deletion.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.organizations
    ADD COLUMN content_translations_enabled boolean DEFAULT false NOT NULL,
    ADD COLUMN content_reference_locale text DEFAULT 'fr' NOT NULL,
    ADD COLUMN content_locales text[] DEFAULT ARRAY[]::text[] NOT NULL,
    ADD CONSTRAINT organizations_content_locales_check CHECK (
        cardinality(content_locales) <= 32
        AND NOT content_reference_locale = ANY (content_locales)
        AND (NOT content_translations_enabled OR cardinality(content_locales) >= 1));
-- Until an administrator chooses, the reference is the default language of the organization.
UPDATE public.organizations SET content_reference_locale = default_locale;

-- {"en": {"name": "…", "description": "…"}}; an object uses the keys of its text attributes.
ALTER TABLE public.processes
    ADD COLUMN translations jsonb DEFAULT '{}'::jsonb NOT NULL,
    ADD CONSTRAINT processes_translations_check CHECK (jsonb_typeof(translations) = 'object');
ALTER TABLE public.inventory_objects
    ADD COLUMN translations jsonb DEFAULT '{}'::jsonb NOT NULL,
    ADD CONSTRAINT inventory_objects_translations_check CHECK (jsonb_typeof(translations) = 'object');

-- app.content_locale is set for a request that asks for a translated language the
-- organization offers; app.content_locales lists the languages a search looks into. Both are
-- empty when the option is off, and every function below then answers the reference.
CREATE FUNCTION public.scalengi_translated(translations jsonb, field text, source text) RETURNS text
    LANGUAGE sql STABLE
    AS $$ SELECT coalesce(nullif(translations->current_setting('app.content_locale', true)->>field, ''), source) $$;

CREATE FUNCTION public.scalengi_translations_text(translations jsonb, fields text[]) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT coalesce((SELECT string_agg(f.value, E'\n')
  FROM unnest(string_to_array(current_setting('app.content_locales', true), ',')) l(locale)
  CROSS JOIN LATERAL jsonb_each_text(coalesce(translations->l.locale, '{}'::jsonb)) f
  WHERE f.key = ANY(fields)), '') $$;

-- The translations somebody reads: with an approval workflow, those of the version in force,
-- never the ones still waiting in the draft. While the option is off nobody reads any, and a
-- list of a thousand diagrams must not pay for them.
CREATE FUNCTION public.scalengi_reader_translations(organization uuid, process uuid, actor uuid, current jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN coalesce(current_setting('app.content_locales', true), '') = '' THEN '{}'::jsonb
 WHEN scalengi_reads_draft(organization,process,actor)
  OR NOT coalesce((SELECT kv.workflow_id IS NOT NULL FROM processes p JOIN category_validation kv ON kv.org_id=p.org_id AND kv.category_id=p.category_id WHERE p.org_id=organization AND p.id=process),
   (SELECT cv.default_workflow_id IS NOT NULL FROM processes p JOIN catalog_validation cv ON cv.org_id=p.org_id AND cv.catalog_id=p.catalog_id WHERE p.org_id=organization AND p.id=process),false)
 THEN current
 ELSE coalesce((SELECT coalesce(v.metadata->'translations','{}'::jsonb) FROM process_versions v WHERE v.org_id=organization AND v.process_id=process AND v.status='published'),current) END $$;

-- The name somebody reads, in the language of the request.
CREATE FUNCTION public.scalengi_reader_name(organization uuid, process uuid, actor uuid, current text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT CASE WHEN coalesce(current_setting('app.content_locale', true), '') = ''
 THEN scalengi_reader_text(organization,process,actor,'name',current)
 ELSE scalengi_translated(
  (SELECT scalengi_reader_translations(p.org_id,p.id,actor,p.translations) FROM processes p WHERE p.org_id=organization AND p.id=process),
  'name',scalengi_reader_text(organization,process,actor,'name',current)) END $$;

REVOKE ALL ON FUNCTION public.scalengi_translated(jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.scalengi_translations_text(jsonb,text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.scalengi_reader_translations(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.scalengi_reader_name(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.scalengi_translated(jsonb,text,text) TO scalengi_app;
GRANT EXECUTE ON FUNCTION public.scalengi_translations_text(jsonb,text[]) TO scalengi_app;
GRANT EXECUTE ON FUNCTION public.scalengi_reader_translations(uuid,uuid,uuid,jsonb) TO scalengi_app;
GRANT EXECUTE ON FUNCTION public.scalengi_reader_name(uuid,uuid,uuid,text) TO scalengi_app;

INSERT INTO public.schema_migrations(version) VALUES ('022');
COMMIT;
