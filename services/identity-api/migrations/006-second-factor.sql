-- Second factor of accounts with a password (ADR 0063): a time-based one-time code (RFC 6238)
-- and single-use recovery codes. Secrets are encrypted by the service with a key that is not
-- in the database; only the SHA-256 of a recovery code is kept.
CREATE TABLE second_factors (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    -- The secret in use, and since when. Both absent until a first code confirms it.
    secret BYTEA,
    enabled_at BIGINT,
    -- A secret shown on screen and not confirmed yet: a first one, or the one of a new device.
    pending_secret BYTEA,
    pending_since BIGINT,
    -- Time step of the last accepted code: a code works once.
    last_step BIGINT NOT NULL DEFAULT 0,
    -- Refused codes since the last accepted one; every fifth locks codes, longer each time.
    failed_attempts BIGINT NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    locked_until BIGINT,
    CHECK ((secret IS NULL) = (enabled_at IS NULL)),
    CHECK ((pending_secret IS NULL) = (pending_since IS NULL))
);
CREATE TABLE recovery_codes (
    user_id TEXT NOT NULL REFERENCES second_factors(user_id) ON DELETE CASCADE,
    code_hash BYTEA NOT NULL CHECK (length(code_hash) = 32),
    used_at BIGINT,
    PRIMARY KEY (user_id, code_hash)
);
-- Who must have one is the settings key second_factor_required: admins or everyone, nobody
-- without a choice.
