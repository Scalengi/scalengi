-- Security journal of the instance: sign-ins, refusals, password, account and sign-in
-- setting changes. Separate from the audit trail of each organization, which lives in the
-- Core database. The runtime role may only read and add (grants in the migrate command):
-- nothing edits an event, and only the retention below removes one.
CREATE TABLE security_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    action TEXT NOT NULL CHECK (action ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$' AND char_length(action) <= 80),
    outcome TEXT NOT NULL CHECK (outcome IN ('success','failure')),
    reason TEXT CHECK (char_length(reason) <= 80),
    -- Who acted, named as they were then: no foreign key, an event outlives its account.
    actor_id TEXT,
    actor_email TEXT CHECK (char_length(actor_email) <= 254),
    actor_name TEXT CHECK (char_length(actor_name) <= 200),
    -- The account concerned; for a refused sign-in, the address that was typed.
    subject_id TEXT,
    subject_email TEXT CHECK (char_length(subject_email) <= 254),
    subject_name TEXT CHECK (char_length(subject_name) <= 200),
    request_id TEXT CHECK (char_length(request_id) <= 64),
    client_address TEXT CHECK (char_length(client_address) <= 64),
    user_agent TEXT CHECK (char_length(user_agent) <= 300),
    details JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object')
);
CREATE INDEX security_events_created ON security_events(created_at);
-- Applies the retention with the rights of the schema owner. It takes no argument and never
-- removes an event younger than 30 days: whoever takes an administrator account over cannot
-- use the retention to erase what they just did. 0 keeps events forever; without a stored
-- choice (settings key security_retention_days), events are kept for 365 days.
DO $migration$
BEGIN
    EXECUTE format($create$
        CREATE FUNCTION purge_security_events() RETURNS BIGINT
            LANGUAGE sql SECURITY DEFINER SET search_path TO %I, pg_temp
            AS $body$
            WITH kept AS (
                SELECT coalesce((SELECT value::int FROM settings
                    WHERE key = 'security_retention_days' AND value ~ '^[0-9]{1,4}$'), 365) AS days
            ), gone AS (
                DELETE FROM security_events e USING kept
                WHERE kept.days > 0
                  AND e.created_at < now() - make_interval(days => greatest(kept.days, 30))
                RETURNING 1
            )
            SELECT count(*) FROM gone
        $body$ $create$, current_schema());
END
$migration$;
REVOKE ALL ON FUNCTION purge_security_events() FROM PUBLIC;
