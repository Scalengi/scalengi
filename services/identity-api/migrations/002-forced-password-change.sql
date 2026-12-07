-- A password set by an administrator (creation, reset, or
-- a switch from single sign-on to a password) must be changed at the next sign-in. The
-- account's own password change clears the flag.
ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
-- An account that signs in with single sign-on only keeps no password hash.
UPDATE users SET password_hash = '' WHERE auth_provider = 'oidc' AND password_hash <> '';
