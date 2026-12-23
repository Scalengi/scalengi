#!/usr/bin/env python3
"""Operator DDL only. Runtime never executes this script or owns these tables."""
from pathlib import Path
import hashlib, os, re, subprocess
container = os.environ.get('SCALENGI_IDENTITY_DATABASE_CONTAINER', 'scalengi-identity-dev-identity-database-1')
database = os.environ.get('SCALENGI_IDENTITY_DATABASE_NAME', 'scalengi_identity')
if not re.fullmatch(r'[a-z][a-z0-9_]*', database):
    raise SystemExit('Invalid identity database name')
# Only repository-owned, versioned SQL is interpolated; credentials are not in argv.
# Each file is applied once, in order, and its digest is checked on every later run.
MIGRATIONS = [
    (1, 'services/identity-api/migrations/001-identity.sql'),
    (2, 'services/identity-api/migrations/002-forced-password-change.sql'),
    (3, 'services/identity-api/migrations/003-security-events.sql'),
    (4, 'services/identity-api/migrations/004-session-devices.sql'),
    (5, 'services/identity-api/migrations/005-security-chain.sql'),
    (6, 'services/identity-api/migrations/006-second-factor.sql'),
]
sql = """BEGIN;
SELECT pg_advisory_xact_lock(1935897190);
CREATE TABLE IF NOT EXISTS identity_schema_versions (version BIGINT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
"""
for version, path in MIGRATIONS:
    source = Path(path).read_text()
    digest = hashlib.sha256(source.encode()).hexdigest()
    sql += f"SELECT CASE WHEN EXISTS(SELECT 1 FROM identity_schema_versions WHERE version={version}) THEN 'true' ELSE 'false' END AS applied \\gset\n"
    sql += "\\if :applied\n"
    sql += f"DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM identity_schema_versions WHERE version={version} AND sha256='{digest}') THEN RAISE EXCEPTION 'Identity migration checksum mismatch'; END IF; END $$;\n"
    sql += "\\else\n" + source + f"\nINSERT INTO identity_schema_versions(version,sha256) VALUES({version},'{digest}');\n\\endif\n"
sql += "GRANT SELECT, INSERT, UPDATE, DELETE ON users, oidc_identities, settings, tower_sessions, second_factors, recovery_codes TO identity_app;\nGRANT SELECT ON identity_schema_versions TO identity_app;\nGRANT SELECT, INSERT ON security_events TO identity_app;\nGRANT SELECT ON security_chain TO identity_app;\nGRANT EXECUTE ON FUNCTION purge_security_events(), seal_security_events() TO identity_app;\nCOMMIT;\n"
subprocess.run(['docker','exec','-i',container,'psql','-X','-v','ON_ERROR_STOP=1','-U','identity_migrator','-d',database], input=sql, text=True, check=True, stdout=subprocess.DEVNULL)
print(f'Identity schema version {MIGRATIONS[-1][0]} applied/verified with operator role')
