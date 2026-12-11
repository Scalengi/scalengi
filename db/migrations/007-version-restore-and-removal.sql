-- Scalengi 1.1.0: a restored version names its source, and administrators remove a
-- version from the history (owner review 2026-12-11).
--
-- Without a workflow, restoring publishes at once: the new version in force records the
-- version it came from. A removed version leaves the list of versions but stays in the
-- database for the audit trail; neither the version in force nor a proposal is removed.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.process_versions
    ADD COLUMN restored_from uuid,
    ADD COLUMN removed_at timestamp with time zone,
    ADD COLUMN removed_by uuid,
    ADD CONSTRAINT process_versions_restored_from_fkey
        FOREIGN KEY (org_id, process_id, restored_from)
        REFERENCES public.process_versions(org_id, process_id, id),
    ADD CONSTRAINT process_versions_removal_check
        CHECK ((removed_at IS NULL) = (removed_by IS NULL));

GRANT UPDATE(restored_from) ON TABLE public.process_versions TO scalengi_app;
GRANT UPDATE(removed_at) ON TABLE public.process_versions TO scalengi_app;
GRANT UPDATE(removed_by) ON TABLE public.process_versions TO scalengi_app;

INSERT INTO public.schema_migrations(version) VALUES ('007');
COMMIT;
