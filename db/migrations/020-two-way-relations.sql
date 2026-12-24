-- Relations of the metamodel read in both directions (backlog #73, ADR 0055).
-- A relation type becomes an object of its own: a text per direction, how many links each
-- side takes, and its rules. It keeps the identifier and the key of the attribute it was.
-- inventory_relations becomes the only place a link is stored: the copy in the values of
-- the source object goes, after a check that both agree. A difference stops the migration
-- with the objects concerned; nothing is dropped silently.
BEGIN;
SET LOCAL client_min_messages = warning;
-- A migrator that row policies filter must fail here, never convert half of the rows.
SET LOCAL row_security = off;

-- 1. Links and values must say the same thing before one of them goes.
DO $$
DECLARE differences bigint; sample text;
BEGIN
  -- Step 5 takes the relations out of the types: each one must have its row here.
  SELECT string_agg(d.id::text || ' ' || coalesce(a ->> 'key', ''), ', ') INTO sample
  FROM public.inventory_definitions d CROSS JOIN LATERAL jsonb_array_elements(d.attributes) a
  WHERE a ->> 'type' = 'relation' AND NOT EXISTS (
    SELECT 1 FROM public.inventory_relation_types t
    WHERE t.org_id = d.org_id AND t.inventory_id = d.id AND t.attribute_id::text = lower(a ->> 'id'));
  IF sample IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 020 stopped, nothing was changed: relations of these types are missing from the relation table (type, key): %', sample;
  END IF;
  -- The API accepted an identifier in capitals or without hyphens: only its digits count.
  WITH stored AS (
    SELECT o.org_id, o.id AS source_id, t.attribute_id,
           regexp_replace(replace(lower(x.target), 'urn:uuid:', ''), '[^0-9a-z]', '', 'g') AS target
    FROM public.inventory_relation_types t
    JOIN public.inventory_definitions d ON d.org_id = t.org_id AND d.id = t.inventory_id
    CROSS JOIN LATERAL jsonb_array_elements(d.attributes) a
    JOIN public.inventory_objects o ON o.org_id = t.org_id AND o.inventory_id = t.inventory_id
    CROSS JOIN LATERAL (SELECT o."values" -> (a ->> 'key') AS value) v
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(v.value) = 'array' THEN v.value
           WHEN jsonb_typeof(v.value) = 'string' AND v.value <> '""'::jsonb THEN jsonb_build_array(v.value)
           ELSE '[]'::jsonb END) x(target)
    WHERE a ->> 'type' = 'relation' AND (a ->> 'id')::uuid = t.attribute_id
  ), links AS (
    SELECT org_id, source_id, attribute_id, replace(target_id::text, '-', '') AS target FROM public.inventory_relations
  ), difference AS (
    SELECT coalesce(s.source_id, l.source_id) AS source_id
    FROM stored s FULL JOIN links l USING (org_id, source_id, attribute_id, target)
    WHERE s.target IS NULL OR l.target IS NULL
  )
  SELECT count(*), (SELECT string_agg(y.source_id::text, ', ') FROM (SELECT DISTINCT source_id FROM difference ORDER BY source_id LIMIT 10) y)
  INTO differences, sample FROM difference;
  IF differences > 0 THEN
    RAISE EXCEPTION 'Migration 020 stopped, nothing was changed: % relation links differ between the inventory objects and the link table. Objects concerned (first ten): %', differences, sample;
  END IF;
END $$;

-- 2. The relation type, as an object.
ALTER TABLE public.inventory_relation_types
    ADD COLUMN key text,
    ADD COLUMN forward_label text,
    ADD COLUMN reverse_label text,
    ADD COLUMN description text DEFAULT '' NOT NULL,
    -- How many targets one source may have, and how many sources one target may have.
    ADD COLUMN targets_per_source text DEFAULT 'multiple' NOT NULL,
    ADD COLUMN sources_per_target text DEFAULT 'multiple' NOT NULL,
    -- Each source needs a target (refused without one); each target should have a source (shown).
    ADD COLUMN target_required boolean DEFAULT false NOT NULL,
    ADD COLUMN source_required boolean DEFAULT false NOT NULL,
    ADD COLUMN is_symmetric boolean DEFAULT false NOT NULL,
    ADD COLUMN acyclic boolean DEFAULT false NOT NULL,
    ADD COLUMN "position" integer DEFAULT 0 NOT NULL,
    ADD COLUMN version bigint DEFAULT 1 NOT NULL,
    ADD COLUMN created_at timestamp with time zone DEFAULT now() NOT NULL,
    ADD COLUMN updated_at timestamp with time zone DEFAULT now() NOT NULL;

UPDATE public.inventory_relation_types t
SET key = a.item ->> 'key',
    forward_label = a.item ->> 'label',
    targets_per_source = a.item ->> 'relationCardinality',
    target_required = coalesce((a.item ->> 'required')::boolean, false),
    "position" = a.place
FROM public.inventory_definitions d
CROSS JOIN LATERAL jsonb_array_elements(d.attributes) WITH ORDINALITY a(item, place)
WHERE d.org_id = t.org_id AND d.id = t.inventory_id
  AND a.item ->> 'type' = 'relation' AND (a.item ->> 'id')::uuid = t.attribute_id;

-- 3. Relations of the initial metamodel nobody renamed receive their two texts, in the
-- language they were installed in. The others keep their label and wait for a second text.
CREATE TEMPORARY TABLE starter_relations (
    id uuid, label text, forward_label text, reverse_label text, lang text) ON COMMIT DROP;
INSERT INTO starter_relations VALUES
    ('0c82efea-78a9-5339-a8a3-33ee8a25260b', 'Entités concernées', 'concerne', 'est concernée par', 'fr'),
    ('0c82efea-78a9-5339-a8a3-33ee8a25260b', 'Entities concerned', 'concerns', 'is concerned by', 'en'),
    ('0c82efea-78a9-5339-a8a3-33ee8a25260b', 'Entidades afectadas', 'concierne a', 'está afectada por', 'es'),
    ('0c82efea-78a9-5339-a8a3-33ee8a25260b', 'Betroffene Einheiten', 'betrifft', 'ist betroffen von', 'de'),
    ('d6d969e4-8bdb-5503-b490-d1541a0743d1', 'Plateformes alignées', 'oriente', 'est alignée sur', 'fr'),
    ('d6d969e4-8bdb-5503-b490-d1541a0743d1', 'Aligned platforms', 'guides', 'is aligned with', 'en'),
    ('d6d969e4-8bdb-5503-b490-d1541a0743d1', 'Plataformas alineadas', 'orienta', 'está alineada con', 'es'),
    ('d6d969e4-8bdb-5503-b490-d1541a0743d1', 'Ausgerichtete Plattformen', 'leitet', 'ist ausgerichtet auf', 'de'),
    ('ef741c4c-ad9d-53f1-93ab-a738dfd9e789', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('ef741c4c-ad9d-53f1-93ab-a738dfd9e789', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('ef741c4c-ad9d-53f1-93ab-a738dfd9e789', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('ef741c4c-ad9d-53f1-93ab-a738dfd9e789', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('8b26e4f5-f463-5bcf-ba8c-cbaecf66af4a', 'Regroupe les capacités', 'regroupe', 'fait partie de', 'fr'),
    ('8b26e4f5-f463-5bcf-ba8c-cbaecf66af4a', 'Groups capabilities', 'groups', 'is part of', 'en'),
    ('8b26e4f5-f463-5bcf-ba8c-cbaecf66af4a', 'Agrupa las capacidades', 'agrupa', 'forma parte de', 'es'),
    ('8b26e4f5-f463-5bcf-ba8c-cbaecf66af4a', 'Bündelt Fähigkeiten', 'bündelt', 'ist Teil von', 'de'),
    ('5068331e-a87e-58fb-b5d5-fff41c78d7f2', 'Regroupe les applications', 'regroupe', 'fait partie de', 'fr'),
    ('5068331e-a87e-58fb-b5d5-fff41c78d7f2', 'Groups applications', 'groups', 'is part of', 'en'),
    ('5068331e-a87e-58fb-b5d5-fff41c78d7f2', 'Agrupa las aplicaciones', 'agrupa', 'forma parte de', 'es'),
    ('5068331e-a87e-58fb-b5d5-fff41c78d7f2', 'Bündelt Anwendungen', 'bündelt', 'ist Teil von', 'de'),
    ('3623da86-e14e-5f77-9079-e05956f9422b', 'Regroupe les composants IT', 'regroupe', 'fait partie de', 'fr'),
    ('3623da86-e14e-5f77-9079-e05956f9422b', 'Groups IT components', 'groups', 'is part of', 'en'),
    ('3623da86-e14e-5f77-9079-e05956f9422b', 'Agrupa los componentes TI', 'agrupa', 'forma parte de', 'es'),
    ('3623da86-e14e-5f77-9079-e05956f9422b', 'Bündelt IT-Komponenten', 'bündelt', 'ist Teil von', 'de'),
    ('2b8f52b0-262b-5d5a-923c-807a086c5848', 'Entités responsables', 'est sous la responsabilité de', 'est responsable de', 'fr'),
    ('2b8f52b0-262b-5d5a-923c-807a086c5848', 'Responsible entities', 'is owned by', 'is responsible for', 'en'),
    ('2b8f52b0-262b-5d5a-923c-807a086c5848', 'Entidades responsables', 'está a cargo de', 'es responsable de', 'es'),
    ('2b8f52b0-262b-5d5a-923c-807a086c5848', 'Verantwortliche Einheiten', 'liegt in der Verantwortung von', 'ist verantwortlich für', 'de'),
    ('9dbee608-c7b3-5a4f-869b-085e4b6b9d76', 'Contribue aux objectifs', 'contribue à', 'reçoit la contribution de', 'fr'),
    ('9dbee608-c7b3-5a4f-869b-085e4b6b9d76', 'Contributes to objectives', 'contributes to', 'receives contributions from', 'en'),
    ('9dbee608-c7b3-5a4f-869b-085e4b6b9d76', 'Contribuye a los objetivos', 'contribuye a', 'recibe la contribución de', 'es'),
    ('9dbee608-c7b3-5a4f-869b-085e4b6b9d76', 'Trägt zu Zielen bei', 'trägt bei zu', 'erhält Beiträge von', 'de'),
    ('491ced49-380c-53a5-9082-4fbd6793c38b', 'Transforme les capacités', 'transforme', 'est transformée par', 'fr'),
    ('491ced49-380c-53a5-9082-4fbd6793c38b', 'Transforms capabilities', 'transforms', 'is transformed by', 'en'),
    ('491ced49-380c-53a5-9082-4fbd6793c38b', 'Transforma las capacidades', 'transforma', 'es transformada por', 'es'),
    ('491ced49-380c-53a5-9082-4fbd6793c38b', 'Transformiert Fähigkeiten', 'verändert', 'wird verändert durch', 'de'),
    ('1ae514df-ae7f-53d8-8d16-9834535dad9c', 'Transforme les applications', 'transforme', 'est transformée par', 'fr'),
    ('1ae514df-ae7f-53d8-8d16-9834535dad9c', 'Transforms applications', 'transforms', 'is transformed by', 'en'),
    ('1ae514df-ae7f-53d8-8d16-9834535dad9c', 'Transforma las aplicaciones', 'transforma', 'es transformada por', 'es'),
    ('1ae514df-ae7f-53d8-8d16-9834535dad9c', 'Transformiert Anwendungen', 'verändert', 'wird verändert durch', 'de'),
    ('2af14870-22a2-52a9-b3fd-d3512686ccb4', 'Transforme les composants IT', 'transforme', 'est transformé par', 'fr'),
    ('2af14870-22a2-52a9-b3fd-d3512686ccb4', 'Transforms IT components', 'transforms', 'is transformed by', 'en'),
    ('2af14870-22a2-52a9-b3fd-d3512686ccb4', 'Transforma los componentes TI', 'transforma', 'es transformado por', 'es'),
    ('2af14870-22a2-52a9-b3fd-d3512686ccb4', 'Transformiert IT-Komponenten', 'verändert', 'wird verändert durch', 'de'),
    ('7b875692-0561-57b7-aaeb-45aeb6abace6', 'Fait évoluer les plateformes', 'fait évoluer', 'évolue grâce à', 'fr'),
    ('7b875692-0561-57b7-aaeb-45aeb6abace6', 'Evolves platforms', 'evolves', 'evolves through', 'en'),
    ('7b875692-0561-57b7-aaeb-45aeb6abace6', 'Hace evolucionar las plataformas', 'hace evolucionar', 'evoluciona gracias a', 'es'),
    ('7b875692-0561-57b7-aaeb-45aeb6abace6', 'Entwickelt Plattformen weiter', 'entwickelt weiter', 'entwickelt sich weiter durch', 'de'),
    ('75a45a7d-d546-5e1a-babc-f34dc2738c77', 'Entités impliquées', 'implique', 'est impliquée dans', 'fr'),
    ('75a45a7d-d546-5e1a-babc-f34dc2738c77', 'Entities involved', 'involves', 'is involved in', 'en'),
    ('75a45a7d-d546-5e1a-babc-f34dc2738c77', 'Entidades implicadas', 'implica a', 'participa en', 'es'),
    ('75a45a7d-d546-5e1a-babc-f34dc2738c77', 'Beteiligte Einheiten', 'bezieht ein', 'ist beteiligt an', 'de'),
    ('4bc14d26-4a48-537b-bf18-cdcad6c11278', 'Bloquée par les initiatives', 'est bloquée par', 'bloque', 'fr'),
    ('4bc14d26-4a48-537b-bf18-cdcad6c11278', 'Blocked by initiatives', 'is blocked by', 'blocks', 'en'),
    ('4bc14d26-4a48-537b-bf18-cdcad6c11278', 'Bloqueada por las iniciativas', 'está bloqueada por', 'bloquea', 'es'),
    ('4bc14d26-4a48-537b-bf18-cdcad6c11278', 'Blockiert durch Initiativen', 'wird blockiert von', 'blockiert', 'de'),
    ('cba4267c-9ca7-595b-b504-fe783ff5f250', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('cba4267c-9ca7-595b-b504-fe783ff5f250', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('cba4267c-9ca7-595b-b504-fe783ff5f250', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('cba4267c-9ca7-595b-b504-fe783ff5f250', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('f8e5dc9e-5156-50fa-afc2-2a0c481fda38', 'Dépend de', 'dépend de', 'est nécessaire à', 'fr'),
    ('f8e5dc9e-5156-50fa-afc2-2a0c481fda38', 'Depends on', 'depends on', 'is required by', 'en'),
    ('f8e5dc9e-5156-50fa-afc2-2a0c481fda38', 'Depende de', 'depende de', 'es requisito de', 'es'),
    ('f8e5dc9e-5156-50fa-afc2-2a0c481fda38', 'Hängt ab von', 'hängt ab von', 'ist erforderlich für', 'de'),
    ('d891e8f5-3428-5895-99e8-9fd340d0c2dd', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('d891e8f5-3428-5895-99e8-9fd340d0c2dd', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('d891e8f5-3428-5895-99e8-9fd340d0c2dd', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('d891e8f5-3428-5895-99e8-9fd340d0c2dd', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('9b886749-0fff-55c1-abe6-1899d46fbdbd', 'Contribue aux objectifs', 'contribue à', 'reçoit la contribution de', 'fr'),
    ('9b886749-0fff-55c1-abe6-1899d46fbdbd', 'Contributes to objectives', 'contributes to', 'receives contributions from', 'en'),
    ('9b886749-0fff-55c1-abe6-1899d46fbdbd', 'Contribuye a los objetivos', 'contribuye a', 'recibe la contribución de', 'es'),
    ('9b886749-0fff-55c1-abe6-1899d46fbdbd', 'Trägt zu Zielen bei', 'trägt bei zu', 'erhält Beiträge von', 'de'),
    ('80151129-79dc-5928-a9db-aaaf0a314dc7', 'Mobilisée dans les contextes', 'est mobilisée dans', 'mobilise', 'fr'),
    ('80151129-79dc-5928-a9db-aaaf0a314dc7', 'Used in contexts', 'is used in', 'uses', 'en'),
    ('80151129-79dc-5928-a9db-aaaf0a314dc7', 'Movilizada en los contextos', 'interviene en', 'moviliza', 'es'),
    ('80151129-79dc-5928-a9db-aaaf0a314dc7', 'Eingesetzt in Kontexten', 'wird eingesetzt in', 'setzt ein', 'de'),
    ('e7da5120-be0a-5e44-9325-a3348dd89b38', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('e7da5120-be0a-5e44-9325-a3348dd89b38', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('e7da5120-be0a-5e44-9325-a3348dd89b38', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('e7da5120-be0a-5e44-9325-a3348dd89b38', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('eb1de937-9fc8-56ba-976a-905eed22652d', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('eb1de937-9fc8-56ba-976a-905eed22652d', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('eb1de937-9fc8-56ba-976a-905eed22652d', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('eb1de937-9fc8-56ba-976a-905eed22652d', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('b64c8cb7-b74b-56f8-9a6a-494455ad00c9', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('b64c8cb7-b74b-56f8-9a6a-494455ad00c9', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('b64c8cb7-b74b-56f8-9a6a-494455ad00c9', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('b64c8cb7-b74b-56f8-9a6a-494455ad00c9', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('397bc9b0-bce4-5d97-8686-e668b925c6c5', 'Dépend de', 'dépend de', 'est nécessaire à', 'fr'),
    ('397bc9b0-bce4-5d97-8686-e668b925c6c5', 'Depends on', 'depends on', 'is required by', 'en'),
    ('397bc9b0-bce4-5d97-8686-e668b925c6c5', 'Depende de', 'depende de', 'es requisito de', 'es'),
    ('397bc9b0-bce4-5d97-8686-e668b925c6c5', 'Hängt ab von', 'hängt ab von', 'ist erforderlich für', 'de'),
    ('43ce2dcf-3379-5d0d-966c-c100a6706730', 'Soutient les capacités', 'soutient', 'est soutenue par', 'fr'),
    ('43ce2dcf-3379-5d0d-966c-c100a6706730', 'Supports capabilities', 'supports', 'is supported by', 'en'),
    ('43ce2dcf-3379-5d0d-966c-c100a6706730', 'Soporta las capacidades', 'da soporte a', 'recibe soporte de', 'es'),
    ('43ce2dcf-3379-5d0d-966c-c100a6706730', 'Unterstützt Fähigkeiten', 'unterstützt', 'wird unterstützt von', 'de'),
    ('c1ce3135-957e-545b-9f23-173a2eba0148', 'Utilisée par les organisations', 'est utilisée par', 'utilise', 'fr'),
    ('c1ce3135-957e-545b-9f23-173a2eba0148', 'Used by organizations', 'is used by', 'uses', 'en'),
    ('c1ce3135-957e-545b-9f23-173a2eba0148', 'Utilizada por las organizaciones', 'es utilizada por', 'utiliza', 'es'),
    ('c1ce3135-957e-545b-9f23-173a2eba0148', 'Genutzt von Organisationen', 'wird genutzt von', 'nutzt', 'de'),
    ('f82c9db8-3440-5639-b6ff-3a2cee86e8c0', 'Utilisée dans les contextes', 'est utilisée dans', 'utilise', 'fr'),
    ('f82c9db8-3440-5639-b6ff-3a2cee86e8c0', 'Used in contexts', 'is used in', 'uses', 'en'),
    ('f82c9db8-3440-5639-b6ff-3a2cee86e8c0', 'Utilizada en los contextos', 'se utiliza en', 'utiliza', 'es'),
    ('f82c9db8-3440-5639-b6ff-3a2cee86e8c0', 'Genutzt in Kontexten', 'wird genutzt in', 'nutzt', 'de'),
    ('470501df-7629-595e-b9b4-3dc6ee505891', 'Manipule les données', 'manipule', 'est manipulé par', 'fr'),
    ('470501df-7629-595e-b9b4-3dc6ee505891', 'Handles data', 'handles', 'is handled by', 'en'),
    ('470501df-7629-595e-b9b4-3dc6ee505891', 'Maneja los datos', 'gestiona', 'es gestionado por', 'es'),
    ('470501df-7629-595e-b9b4-3dc6ee505891', 'Verarbeitet Daten', 'verarbeitet', 'wird verarbeitet von', 'de'),
    ('ebf5a8e5-0e4e-5a99-b1ea-26377e6a47c0', 'S’appuie sur les composants IT', 'utilise', 'est utilisé par', 'fr'),
    ('ebf5a8e5-0e4e-5a99-b1ea-26377e6a47c0', 'Relies on IT components', 'uses', 'is used by', 'en'),
    ('ebf5a8e5-0e4e-5a99-b1ea-26377e6a47c0', 'Se apoya en los componentes TI', 'utiliza', 'es utilizado por', 'es'),
    ('ebf5a8e5-0e4e-5a99-b1ea-26377e6a47c0', 'Stützt sich auf IT-Komponenten', 'nutzt', 'wird genutzt von', 'de'),
    ('5c2f345f-08e8-5e71-b25e-020072343541', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('5c2f345f-08e8-5e71-b25e-020072343541', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('5c2f345f-08e8-5e71-b25e-020072343541', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('5c2f345f-08e8-5e71-b25e-020072343541', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de'),
    ('295d3e10-e998-5bbf-8de8-ceaa40c82c03', 'Dépend de', 'dépend de', 'est nécessaire à', 'fr'),
    ('295d3e10-e998-5bbf-8de8-ceaa40c82c03', 'Depends on', 'depends on', 'is required by', 'en'),
    ('295d3e10-e998-5bbf-8de8-ceaa40c82c03', 'Depende de', 'depende de', 'es requisito de', 'es'),
    ('295d3e10-e998-5bbf-8de8-ceaa40c82c03', 'Hängt ab von', 'hängt ab von', 'ist erforderlich für', 'de'),
    ('c46da2d9-e379-57ca-b7b7-e47ca0ad9d65', 'Application émettrice', 'est émise par', 'émet', 'fr'),
    ('c46da2d9-e379-57ca-b7b7-e47ca0ad9d65', 'Sending application', 'is provided by', 'provides', 'en'),
    ('c46da2d9-e379-57ca-b7b7-e47ca0ad9d65', 'Aplicación emisora', 'es emitida por', 'emite', 'es'),
    ('c46da2d9-e379-57ca-b7b7-e47ca0ad9d65', 'Sendende Anwendung', 'wird bereitgestellt von', 'stellt bereit', 'de'),
    ('128c3878-2d75-5d82-b90d-b61df97131ab', 'Applications destinataires', 'est reçue par', 'reçoit', 'fr'),
    ('128c3878-2d75-5d82-b90d-b61df97131ab', 'Receiving applications', 'is consumed by', 'consumes', 'en'),
    ('128c3878-2d75-5d82-b90d-b61df97131ab', 'Aplicaciones destinatarias', 'es recibida por', 'recibe', 'es'),
    ('128c3878-2d75-5d82-b90d-b61df97131ab', 'Empfangende Anwendungen', 'wird empfangen von', 'empfängt', 'de'),
    ('e599c73c-0c24-5e0f-951b-fe8bf6975f76', 'Transporte les données', 'transporte', 'est transporté par', 'fr'),
    ('e599c73c-0c24-5e0f-951b-fe8bf6975f76', 'Carries data', 'carries', 'is carried by', 'en'),
    ('e599c73c-0c24-5e0f-951b-fe8bf6975f76', 'Transporta los datos', 'transporta', 'es transportado por', 'es'),
    ('e599c73c-0c24-5e0f-951b-fe8bf6975f76', 'Überträgt Daten', 'überträgt', 'wird übertragen von', 'de'),
    ('7e9fbbb0-88ba-5aaf-a5c3-7b89c894bfac', 'Utilise les composants IT', 'utilise', 'est utilisé par', 'fr'),
    ('7e9fbbb0-88ba-5aaf-a5c3-7b89c894bfac', 'Uses IT components', 'uses', 'is used by', 'en'),
    ('7e9fbbb0-88ba-5aaf-a5c3-7b89c894bfac', 'Utiliza los componentes TI', 'utiliza', 'es utilizado por', 'es'),
    ('7e9fbbb0-88ba-5aaf-a5c3-7b89c894bfac', 'Nutzt IT-Komponenten', 'nutzt', 'wird genutzt von', 'de'),
    ('5144c849-c645-5be9-8db6-da6d717c01be', 'Dépend de', 'dépend de', 'est nécessaire à', 'fr'),
    ('5144c849-c645-5be9-8db6-da6d717c01be', 'Depends on', 'depends on', 'is required by', 'en'),
    ('5144c849-c645-5be9-8db6-da6d717c01be', 'Depende de', 'depende de', 'es requisito de', 'es'),
    ('5144c849-c645-5be9-8db6-da6d717c01be', 'Hängt ab von', 'hängt ab von', 'ist erforderlich für', 'de'),
    ('6c3b10a8-ce84-5e93-bc5e-1545730a917f', 'Fourni par', 'est fourni par', 'fournit', 'fr'),
    ('6c3b10a8-ce84-5e93-bc5e-1545730a917f', 'Provided by', 'is supplied by', 'supplies', 'en'),
    ('6c3b10a8-ce84-5e93-bc5e-1545730a917f', 'Proporcionado por', 'es suministrado por', 'suministra', 'es'),
    ('6c3b10a8-ce84-5e93-bc5e-1545730a917f', 'Bereitgestellt von', 'wird geliefert von', 'liefert', 'de'),
    ('b70e416e-b9d6-5287-9fc7-840f8752bf2a', 'Classé dans les catégories', 'est classé dans', 'regroupe', 'fr'),
    ('b70e416e-b9d6-5287-9fc7-840f8752bf2a', 'Classified in categories', 'is classified in', 'groups', 'en'),
    ('b70e416e-b9d6-5287-9fc7-840f8752bf2a', 'Clasificado en las categorías', 'está clasificado en', 'agrupa', 'es'),
    ('b70e416e-b9d6-5287-9fc7-840f8752bf2a', 'Eingeordnet in Kategorien', 'ist eingeordnet in', 'bündelt', 'de'),
    ('14f12908-2088-5166-87bb-e2d9d1648d99', 'Utilisé par les organisations', 'est utilisé par', 'utilise', 'fr'),
    ('14f12908-2088-5166-87bb-e2d9d1648d99', 'Used by organizations', 'is used by', 'uses', 'en'),
    ('14f12908-2088-5166-87bb-e2d9d1648d99', 'Utilizado por las organizaciones', 'es utilizado por', 'utiliza', 'es'),
    ('14f12908-2088-5166-87bb-e2d9d1648d99', 'Genutzt von Organisationen', 'wird genutzt von', 'nutzt', 'de'),
    ('e8eb7e63-e51d-5fd9-bcf7-b4884e1865ea', 'Dépend de', 'dépend de', 'est nécessaire à', 'fr'),
    ('e8eb7e63-e51d-5fd9-bcf7-b4884e1865ea', 'Depends on', 'depends on', 'is required by', 'en'),
    ('e8eb7e63-e51d-5fd9-bcf7-b4884e1865ea', 'Depende de', 'depende de', 'es requisito de', 'es'),
    ('e8eb7e63-e51d-5fd9-bcf7-b4884e1865ea', 'Hängt ab von', 'hängt ab von', 'ist erforderlich für', 'de'),
    ('38a8dff2-f848-5c19-9245-010357e36efb', 'Parent', 'a pour parent', 'est le parent de', 'fr'),
    ('38a8dff2-f848-5c19-9245-010357e36efb', 'Parent', 'has as parent', 'is the parent of', 'en'),
    ('38a8dff2-f848-5c19-9245-010357e36efb', 'Padre', 'tiene como superior', 'es superior de', 'es'),
    ('38a8dff2-f848-5c19-9245-010357e36efb', 'Übergeordnet', 'ist untergeordnet zu', 'ist übergeordnet zu', 'de');
-- "Parent" is the same word in French and in English: the other relations of the
-- organization tell which one it was installed in, then its language.
UPDATE public.inventory_relation_types t
SET forward_label = p.forward_label, reverse_label = p.reverse_label
FROM starter_relations p
WHERE t.attribute_id = p.id AND t.forward_label = p.label
  AND (NOT EXISTS (SELECT 1 FROM starter_relations q WHERE q.id = p.id AND q.label = p.label AND q.lang <> p.lang)
    OR p.lang = coalesce(
        (SELECT s.lang FROM public.inventory_relation_types o
         JOIN starter_relations s ON s.id = o.attribute_id AND s.label = o.forward_label
         WHERE o.org_id = t.org_id AND s.lang IN ('fr', 'en') AND s.label <> p.label
         GROUP BY s.lang ORDER BY count(*) DESC, s.lang DESC LIMIT 1),
        (SELECT CASE g.default_locale WHEN 'en' THEN 'en' ELSE 'fr' END
         FROM public.organizations g WHERE g.id = t.org_id)));

-- 4. An identifier names one relation of the organization. Two types of an imported file
-- could share one: the later ones take a new identifier, with their links.
ALTER TABLE public.inventory_relations
    DROP CONSTRAINT inventory_relations_org_id_inventory_id_attribute_id_targe_fkey,
    DROP CONSTRAINT inventory_relations_org_id_inventory_id_source_id_fkey;
CREATE TEMPORARY TABLE renamed_relations ON COMMIT DROP AS
SELECT org_id, inventory_id, attribute_id, gen_random_uuid() AS new_id
FROM (SELECT org_id, inventory_id, attribute_id,
             row_number() OVER (PARTITION BY org_id, attribute_id ORDER BY inventory_id) AS place
      FROM public.inventory_relation_types) n
WHERE n.place > 1;
UPDATE public.inventory_relations r SET attribute_id = n.new_id
FROM renamed_relations n
WHERE r.org_id = n.org_id AND r.inventory_id = n.inventory_id AND r.attribute_id = n.attribute_id;
UPDATE public.inventory_relation_types t SET attribute_id = n.new_id
FROM renamed_relations n
WHERE t.org_id = n.org_id AND t.inventory_id = n.inventory_id AND t.attribute_id = n.attribute_id;

ALTER TABLE public.inventory_relation_types
    ALTER COLUMN key SET NOT NULL,
    ALTER COLUMN forward_label SET NOT NULL,
    ADD CONSTRAINT inventory_relation_types_id_key UNIQUE (org_id, attribute_id),
    ADD CONSTRAINT inventory_relation_types_key_key UNIQUE (org_id, inventory_id, key),
    ADD CONSTRAINT inventory_relation_types_labels_check CHECK (
        length(forward_label) BETWEEN 1 AND 120
        AND (reverse_label IS NULL OR length(reverse_label) BETWEEN 1 AND 120)),
    ADD CONSTRAINT inventory_relation_types_description_check CHECK (length(description) <= 2000),
    ADD CONSTRAINT inventory_relation_types_links_check CHECK (
        targets_per_source IN ('single', 'multiple') AND sources_per_target IN ('single', 'multiple')),
    ADD CONSTRAINT inventory_relation_types_symmetric_check CHECK (
        NOT is_symmetric OR (inventory_id = target_inventory_id AND reverse_label IS NULL AND NOT acyclic
                          AND targets_per_source = sources_per_target AND target_required = source_required)),
    ADD CONSTRAINT inventory_relation_types_acyclic_check CHECK (NOT acyclic OR inventory_id = target_inventory_id),
    ADD CONSTRAINT inventory_relation_types_version_check CHECK (version BETWEEN 1 AND 9007199254740991);

-- Deleting an object takes the links it holds, even those its editor may not see; an
-- object other links point to still cannot be deleted. Same for a type and its relations.
ALTER TABLE public.inventory_relations
    ADD CONSTRAINT inventory_relations_type_fkey FOREIGN KEY (org_id, inventory_id, attribute_id, target_inventory_id)
        REFERENCES public.inventory_relation_types(org_id, inventory_id, attribute_id, target_inventory_id),
    ADD CONSTRAINT inventory_relations_source_fkey FOREIGN KEY (org_id, inventory_id, source_id)
        REFERENCES public.inventory_objects(org_id, inventory_id, id) ON DELETE CASCADE;
ALTER TABLE public.inventory_relation_types
    DROP CONSTRAINT inventory_relation_types_org_id_inventory_id_fkey,
    ADD CONSTRAINT inventory_relation_types_source_fkey FOREIGN KEY (org_id, inventory_id)
        REFERENCES public.inventory_definitions(org_id, id) ON DELETE CASCADE;
CREATE INDEX inventory_relation_links ON public.inventory_relations (org_id, attribute_id, target_id);
CREATE INDEX inventory_relation_types_target ON public.inventory_relation_types (org_id, target_inventory_id);

-- 5. The copies go: from the values of the objects, then from the attributes of the types.
UPDATE public.inventory_objects o SET "values" = o."values" - k.keys
FROM (SELECT org_id, inventory_id, array_agg(key) AS keys FROM public.inventory_relation_types GROUP BY 1, 2) k
WHERE o.org_id = k.org_id AND o.inventory_id = k.inventory_id AND o."values" ?| k.keys;
UPDATE public.inventory_definitions d SET attributes = (
    SELECT coalesce(jsonb_agg(a.item ORDER BY a.place), '[]'::jsonb)
    FROM jsonb_array_elements(d.attributes) WITH ORDINALITY a(item, place)
    WHERE a.item ->> 'type' <> 'relation')
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(d.attributes) a(item) WHERE a.item ->> 'type' = 'relation');

-- 6. A relation and its links show only to someone who may read both types.
DROP POLICY inventory_access ON public.inventory_relation_types;
CREATE POLICY inventory_access ON public.inventory_relation_types AS RESTRICTIVE
USING (EXISTS (SELECT 1 FROM public.inventory_definitions d WHERE d.org_id = inventory_relation_types.org_id AND d.id = inventory_relation_types.inventory_id)
   AND EXISTS (SELECT 1 FROM public.inventory_definitions d WHERE d.org_id = inventory_relation_types.org_id AND d.id = inventory_relation_types.target_inventory_id));
DROP POLICY inventory_access ON public.inventory_relations;
CREATE POLICY inventory_access ON public.inventory_relations AS RESTRICTIVE
USING (EXISTS (SELECT 1 FROM public.inventory_definitions d WHERE d.org_id = inventory_relations.org_id AND d.id = inventory_relations.inventory_id)
   AND EXISTS (SELECT 1 FROM public.inventory_definitions d WHERE d.org_id = inventory_relations.org_id AND d.id = inventory_relations.target_inventory_id));

-- An attribute never takes the key of a relation, even one its editor may not see: both
-- answer under that key in the values of an object. Keys of the caller's organization only.
CREATE FUNCTION public.scalengi_relation_keys(inventory uuid) RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
 SELECT coalesce(array_agg(t.key), '{}'::text[]) FROM inventory_relation_types t
 WHERE t.org_id = nullif(current_setting('app.org_id', true), '')::uuid AND t.inventory_id = inventory $$;
REVOKE ALL ON FUNCTION public.scalengi_relation_keys(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.scalengi_relation_keys(uuid) TO scalengi_app;

INSERT INTO public.schema_migrations(version) VALUES ('020');
COMMIT;
