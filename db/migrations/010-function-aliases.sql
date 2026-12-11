-- Scalengi 1.1.0: aliases of functions, and decisions taken by an administrator.
-- A function may be known under other names (a short form, an acronym, a former name):
-- up to five aliases of 1 to 60 characters, the first shown in the RACI matrix
-- (backlog #24). A decision records whether its author decided as an administrator,
-- in place of the step's validators (ADR 0044).
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.business_roles
    ADD COLUMN aliases text[] NOT NULL DEFAULT '{}'::text[],
    ADD CONSTRAINT business_roles_aliases_check CHECK (
        cardinality(aliases) <= 5
        AND array_position(aliases, NULL) IS NULL
        AND coalesce(array_length(aliases, 1), 0) = cardinality(aliases)
    );

ALTER TABLE public.process_review_decisions
    ADD COLUMN as_administrator boolean NOT NULL DEFAULT false;

INSERT INTO public.schema_migrations(version) VALUES ('010');
COMMIT;
