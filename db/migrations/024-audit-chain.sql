-- Integrity of the audit log (backlog #69, ADR 0053). Every event is sealed a few seconds
-- after it is written: the seal holds the fingerprint of the event and a hash that includes
-- the previous seal, one chain per organization. An event changed or removed outside the
-- retention no longer matches its chain: `scalengi-core-api verify-audit` names it.
BEGIN;
SET LOCAL client_min_messages = warning;

ALTER TABLE public.audit_events ADD COLUMN sealed boolean NOT NULL DEFAULT false;
CREATE INDEX audit_events_unsealed ON public.audit_events(org_id, id) WHERE NOT sealed;

-- No foreign key: a seal outlives the event the retention removes, and sealing must never
-- wait for a lock on the organization.
CREATE TABLE public.audit_seals (
    org_id uuid NOT NULL,
    seq bigint NOT NULL,
    event_id bigint NOT NULL UNIQUE,
    event_hash bytea NOT NULL,
    hash bytea NOT NULL,
    -- The retention removed the event; only its fingerprint is left.
    purged boolean NOT NULL DEFAULT false,
    PRIMARY KEY (org_id, seq)
);
CREATE INDEX audit_seals_purged ON public.audit_seals(org_id) WHERE purged;
CREATE TABLE public.audit_chains (
    org_id uuid PRIMARY KEY,
    -- The last seal, so that removing the end of the chain shows.
    seq bigint NOT NULL DEFAULT 0,
    hash bytea NOT NULL DEFAULT '',
    -- The last seal the retention removed: where the check starts.
    start_seq bigint NOT NULL DEFAULT 0,
    start_hash bytea NOT NULL DEFAULT ''
);
-- No policy and no grant: the application reaches both tables through the functions only.
ALTER TABLE public.audit_seals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_chains ENABLE ROW LEVEL SECURITY;

-- Every column but `sealed`, nulls left out: a nullable column added later does not change
-- the fingerprint of the events already sealed. The instant does not depend on the time zone.
CREATE FUNCTION public.audit_event_fingerprint(e public.audit_events) RETURNS bytea
    LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT sha256(convert_to((
    jsonb_strip_nulls(to_jsonb(e) - 'sealed' - 'details')
    || jsonb_build_object('created_at', (extract(epoch FROM e.created_at) * 1000000)::bigint,
                          'details', e.details::text))::text, 'UTF8'))
$$;

-- Seals at most 2000 waiting events and says how many. Events are taken once committed: a
-- transaction that commits late is sealed later, whatever its identifier. The same lock as
-- the purge: both hold the chains of several organizations, one at a time never deadlocks.
CREATE FUNCTION public.seal_audit_events() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  room CONSTANT bigint := 2000;
  total bigint := 0;
  organization uuid;
  chain audit_chains;
  event audit_events;
  fingerprint bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(1935897192);
  FOR organization IN
    SELECT DISTINCT org_id FROM audit_events WHERE NOT sealed ORDER BY org_id
  LOOP
    EXIT WHEN total >= room;
    INSERT INTO audit_chains(org_id) VALUES (organization) ON CONFLICT DO NOTHING;
    SELECT * INTO chain FROM audit_chains WHERE org_id = organization FOR UPDATE;
    FOR event IN
      SELECT * FROM audit_events WHERE org_id = organization AND NOT sealed
      ORDER BY id LIMIT room - total
    LOOP
      fingerprint := audit_event_fingerprint(event);
      chain.seq := chain.seq + 1;
      chain.hash := sha256(chain.hash || fingerprint);
      INSERT INTO audit_seals(org_id, seq, event_id, event_hash, hash)
        VALUES (organization, chain.seq, event.id, fingerprint, chain.hash);
      UPDATE audit_events SET sealed = true WHERE id = event.id;
      total := total + 1;
    END LOOP;
    UPDATE audit_chains SET seq = chain.seq, hash = chain.hash WHERE org_id = organization;
  END LOOP;
  RETURN total;
END $$;

-- The head of every chain, written to the container output: a copy kept elsewhere proves
-- that the chain was not rebuilt.
CREATE FUNCTION public.audit_chain_heads() RETURNS TABLE(org_id uuid, seq bigint, hash text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT c.org_id, c.seq, encode(c.hash, 'hex') FROM audit_chains c WHERE c.seq > 0
$$;

-- Same retention as before. A removed event leaves its seal, marked; the seals at the start
-- of the chain whose events are all gone are then removed too, and the chain starts after them.
CREATE OR REPLACE FUNCTION public.purge_audit_events() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  removed bigint;
  organization uuid;
  cut bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(1935897192);
  PERFORM seal_audit_events();
  WITH gone AS (
    DELETE FROM audit_events e USING organizations o
    WHERE o.id = e.org_id AND o.audit_retention_days > 0 AND e.sealed
      AND e.created_at < now() - make_interval(days => o.audit_retention_days)
    RETURNING e.id
  )
  UPDATE audit_seals s SET purged = true FROM gone WHERE s.event_id = gone.id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  FOR organization IN SELECT DISTINCT org_id FROM audit_seals WHERE purged ORDER BY org_id
  LOOP
    PERFORM 1 FROM audit_chains WHERE org_id = organization FOR UPDATE;
    SELECT coalesce(
      (SELECT min(seq) - 1 FROM audit_seals WHERE org_id = organization AND NOT purged),
      (SELECT max(seq) FROM audit_seals WHERE org_id = organization)) INTO cut;
    UPDATE audit_chains c SET start_seq = s.seq, start_hash = s.hash
      FROM audit_seals s
      WHERE c.org_id = organization AND s.org_id = organization AND s.seq = cut;
    DELETE FROM audit_seals WHERE org_id = organization AND seq <= cut;
  END LOOP;
  RETURN removed;
END $$;

REVOKE ALL ON FUNCTION public.audit_event_fingerprint(public.audit_events),
    public.seal_audit_events(), public.audit_chain_heads() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seal_audit_events(), public.audit_chain_heads() TO scalengi_app;

INSERT INTO public.schema_migrations(version) VALUES ('024');
COMMIT;
