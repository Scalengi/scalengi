-- Scalengi 1.1.0: the proposal follows the draft during approval (ADR 0043, backlog 32).
--
-- A change of meaning made during approval freezes a new proposal and restarts the round
-- on it; the previous proposal stays as an internal copy with its decisions. The people
-- who changed the meaning are the contributors of the round.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.process_reviews
    ADD COLUMN contributors uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    ADD CONSTRAINT process_reviews_contributors_check CHECK (cardinality(contributors) <= 200);

ALTER TABLE public.process_version_events
    DROP CONSTRAINT process_version_events_action_check,
    ADD CONSTRAINT process_version_events_action_check CHECK ((action = ANY (ARRAY['capture'::text, 'submit'::text, 'approve'::text, 'reject'::text, 'publish'::text, 'archive'::text, 'supersede'::text, 'withdraw'::text, 'revise'::text])));

INSERT INTO public.schema_migrations(version) VALUES ('004');
COMMIT;
