CREATE TABLE users (
    id TEXT PRIMARY KEY CHECK (id::uuid::text = id),
    email TEXT NOT NULL CHECK (email = lower(email)),
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    auth_provider TEXT NOT NULL DEFAULT 'local' CHECK (auth_provider IN ('local','oidc','both')),
    session_version TEXT NOT NULL CHECK (length(session_version) > 0),
    role TEXT NOT NULL CHECK (role IN ('admin','member')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    failed_login_attempts BIGINT NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
    locked_until BIGINT,
    last_login_at BIGINT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX users_email_normalized ON users(lower(email));
CREATE TABLE oidc_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    last_login_at BIGINT NOT NULL,
    PRIMARY KEY (issuer, subject),
    UNIQUE (user_id, issuer)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings VALUES ('bootstrap_claimed','false'),('registration_enabled','false');
-- tower-sessions 0.14 / sqlx store 0.15 retain their MessagePack record format.
CREATE TABLE tower_sessions (id TEXT PRIMARY KEY, data BYTEA NOT NULL, expiry_date TIMESTAMPTZ NOT NULL);
CREATE INDEX tower_sessions_expiry ON tower_sessions(expiry_date);
