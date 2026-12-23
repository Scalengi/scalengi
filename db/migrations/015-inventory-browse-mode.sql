-- Browse mode of an inventory (backlog #76).
-- An inventory was open to everyone who may browse inventories, or restricted to chosen
-- people. "Links only" is a third choice: its objects keep their name where a diagram links
-- to them, and only administrators open its list. Existing inventories keep their access.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.inventory_definitions
    ADD COLUMN links_only boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT inventory_definitions_links_only_check CHECK (NOT (links_only AND restricted));

INSERT INTO public.schema_migrations(version) VALUES ('015');
COMMIT;
