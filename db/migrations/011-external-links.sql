-- Scalengi 1.2.0: external links on diagram elements (backlog #38).
-- Next to diagrams and inventory objects, an element may link to a web page: a label and an
-- HTTP(S) address held by the link itself. target_id then identifies the link. Frozen copies
-- keep these links with the others; existing rows are left as they are.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.modeling_process_links
    ADD COLUMN external_label text,
    ADD COLUMN external_url text,
    DROP CONSTRAINT modeling_process_links_check,
    DROP CONSTRAINT modeling_process_links_target_type_check,
    ADD CONSTRAINT modeling_process_links_target_type_check
        CHECK (target_type IN ('process', 'inventory', 'external')),
    ADD CONSTRAINT modeling_process_links_check CHECK (
        (target_type = 'process' AND target_process_id IS NOT NULL
            AND target_process_id = target_id AND target_object_id IS NULL)
        OR (target_type = 'inventory' AND target_object_id IS NOT NULL
            AND target_object_id = target_id AND target_process_id IS NULL)
        OR (target_type = 'external' AND target_process_id IS NULL AND target_object_id IS NULL)
    ),
    ADD CONSTRAINT modeling_process_links_external_check CHECK (
        (target_type = 'external' AND external_label IS NOT NULL AND external_url IS NOT NULL
            AND length(external_label) BETWEEN 1 AND 120
            AND length(external_url) <= 2000 AND external_url ~* '^https?://[^[:space:]]+$')
        OR (target_type <> 'external' AND external_label IS NULL AND external_url IS NULL)
    );

INSERT INTO public.schema_migrations(version) VALUES ('011');
COMMIT;
