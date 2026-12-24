-- Integrity of the security log (backlog #69, ADR 0053). Every event is sealed a few seconds
-- after it is written: the seal holds the fingerprint of the event and a hash that includes
-- the previous seal. An event changed or removed outside the retention no longer matches the
-- chain: `scalengi-identity-api verify-journal` names it.
ALTER TABLE security_events ADD COLUMN sealed BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX security_events_unsealed ON security_events(id) WHERE NOT sealed;
CREATE TABLE security_seals (
    seq BIGINT PRIMARY KEY,
    -- No foreign key: a seal outlives the event the retention removes.
    event_id BIGINT NOT NULL UNIQUE,
    event_hash BYTEA NOT NULL,
    hash BYTEA NOT NULL,
    -- The retention removed the event; only its fingerprint is left.
    purged BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX security_seals_kept ON security_seals(seq) WHERE NOT purged;
CREATE TABLE security_chain (
    only_row BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (only_row),
    -- The last seal, so that removing the end of the chain shows.
    seq BIGINT NOT NULL DEFAULT 0,
    hash BYTEA NOT NULL DEFAULT '',
    -- The last seal the retention removed: where the check starts.
    start_seq BIGINT NOT NULL DEFAULT 0,
    start_hash BYTEA NOT NULL DEFAULT ''
);
INSERT INTO security_chain DEFAULT VALUES;
DO $migration$
BEGIN
    -- Every column but `sealed`, nulls left out: a nullable column added later does not
    -- change the fingerprint of the events already sealed. The instant does not depend on
    -- the time zone.
    EXECUTE format($create$
        CREATE FUNCTION security_event_fingerprint(e security_events) RETURNS BYTEA
            LANGUAGE sql STABLE SET search_path TO %I, pg_temp
            AS $body$
            SELECT sha256(convert_to((
                jsonb_strip_nulls(to_jsonb(e) - 'sealed' - 'details')
                || jsonb_build_object('created_at',
                    (extract(epoch FROM e.created_at) * 1000000)::bigint,
                    'details', e.details::text))::text, 'UTF8'))
        $body$ $create$, current_schema());
    -- Seals at most 2000 waiting events and says how many. Events are taken once committed:
    -- a transaction that commits late is sealed later, whatever its identifier.
    EXECUTE format($create$
        CREATE FUNCTION seal_security_events() RETURNS BIGINT
            LANGUAGE plpgsql SECURITY DEFINER SET search_path TO %I, pg_temp
            AS $body$
            DECLARE
                total BIGINT := 0;
                chain security_chain;
                event security_events;
                fingerprint BYTEA;
            BEGIN
                SELECT * INTO STRICT chain FROM security_chain FOR UPDATE;
                FOR event IN
                    SELECT * FROM security_events WHERE NOT sealed ORDER BY id LIMIT 2000
                LOOP
                    fingerprint := security_event_fingerprint(event);
                    chain.seq := chain.seq + 1;
                    chain.hash := sha256(chain.hash || fingerprint);
                    INSERT INTO security_seals(seq, event_id, event_hash, hash)
                        VALUES (chain.seq, event.id, fingerprint, chain.hash);
                    UPDATE security_events SET sealed = TRUE WHERE id = event.id;
                    total := total + 1;
                END LOOP;
                IF total > 0 THEN
                    UPDATE security_chain SET seq = chain.seq, hash = chain.hash;
                END IF;
                RETURN total;
            END
        $body$ $create$, current_schema());
    -- Same retention as before. A removed event leaves its seal, marked; the seals at the
    -- start of the chain whose events are all gone are then removed too, and the chain
    -- starts after them.
    EXECUTE format($create$
        CREATE OR REPLACE FUNCTION purge_security_events() RETURNS BIGINT
            LANGUAGE plpgsql SECURITY DEFINER SET search_path TO %I, pg_temp
            AS $body$
            DECLARE
                days INT := coalesce((SELECT value::int FROM settings
                    WHERE key = 'security_retention_days' AND value ~ '^[0-9]{1,4}$'), 365);
                removed BIGINT;
                cut BIGINT;
            BEGIN
                PERFORM seal_security_events();
                PERFORM 1 FROM security_chain FOR UPDATE;
                WITH gone AS (
                    DELETE FROM security_events e
                    WHERE days > 0 AND e.sealed
                      AND e.created_at < now() - make_interval(days => greatest(days, 30))
                    RETURNING e.id
                )
                UPDATE security_seals s SET purged = TRUE FROM gone WHERE s.event_id = gone.id;
                GET DIAGNOSTICS removed = ROW_COUNT;
                SELECT coalesce(
                    (SELECT min(seq) - 1 FROM security_seals WHERE NOT purged),
                    (SELECT max(seq) FROM security_seals)) INTO cut;
                UPDATE security_chain c SET start_seq = s.seq, start_hash = s.hash
                    FROM security_seals s WHERE s.seq = cut;
                DELETE FROM security_seals WHERE seq <= cut;
                RETURN removed;
            END
        $body$ $create$, current_schema());
END
$migration$;
REVOKE ALL ON FUNCTION security_event_fingerprint(security_events), seal_security_events(),
    purge_security_events() FROM PUBLIC;
