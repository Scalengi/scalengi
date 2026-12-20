-- Active sessions (backlog #68): which account a session belongs to, from which browser and
-- address, since when and last seen when, so that a person can list their sessions and close
-- one. The columns live on the session row itself: closing a session or letting it expire
-- removes them with it. A session is described from its first request after this upgrade.
ALTER TABLE tower_sessions
    ADD COLUMN user_id TEXT,
    -- What the list shows and a close names: never the session identifier, which is the
    -- secret of the cookie.
    ADD COLUMN handle UUID,
    ADD COLUMN signed_in_at TIMESTAMPTZ,
    ADD COLUMN last_seen_at TIMESTAMPTZ,
    ADD COLUMN user_agent TEXT CHECK (char_length(user_agent) <= 300),
    ADD COLUMN client_address TEXT CHECK (char_length(client_address) <= 64);
CREATE INDEX tower_sessions_user ON tower_sessions(user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX tower_sessions_handle ON tower_sessions(handle) WHERE handle IS NOT NULL;
