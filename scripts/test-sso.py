#!/usr/bin/env python3
"""SSO through the real public Core, isolated identity, and an ephemeral test IdP."""
from pathlib import Path
import os
import subprocess

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
if not Path('.tools/postgres.env').is_file():
    raise SystemExit('Prepare the isolated workspace test database first (port 5458).')
if os.environ.get('SCALENGI_DB_PORT', '5458') != '5458':
    raise SystemExit('The SSO recipe requires the dedicated workspace test database on port 5458')
core = dict(line.split('=', 1) for line in Path('.tools/postgres.env').read_text().splitlines() if '=' in line)
subprocess.run(['python3', 'scripts/prepare-identity-database.py'], check=True)
identity = dict(line.split('=', 1) for line in Path('.tools/identity-postgres.env').read_text().splitlines() if '=' in line)
# Same separate database as scripts/test-workspace.py for parallel work.
database = os.environ.get('SCALENGI_TEST_DATABASE', 'scalengi')
if not database.replace('_', '').isalnum():
    raise SystemExit('SCALENGI_TEST_DATABASE must be a plain database name')
env = dict(os.environ, SCALENGI_IDENTITY_DB_PORT='5460', SCALENGI_IDENTITY_DATABASE_CONTAINER='scalengi-identity-test-identity-database-1')
env['TEST_DATABASE_URL'] = f"postgresql://scalengi_app:{core['SCALENGI_APP_PASSWORD']}@127.0.0.1:5458/{database}"
env['SCALENGI_IDENTITY_TEST_APP_DATABASE_URL'] = f"postgresql://identity_app:{identity['SCALENGI_IDENTITY_APP_PASSWORD']}@127.0.0.1:5460/scalengi_identity"
NODE = ['node', *(['--import', './scripts/browser-coverage.mjs'] if os.environ.get('SCALENGI_COVERAGE') else [])]
compose = ['docker', 'compose', '--env-file', '.tools/identity-postgres.env', '-p', 'scalengi-identity-test', '-f', 'deploy/compose.identity-database.yml']
subprocess.run(['cargo', 'build', '--locked', '--manifest-path', 'services/identity-api/Cargo.toml'], check=True)
try:
    subprocess.run(compose + ['up', '-d', '--wait', '--wait-timeout', '90'], env=env, check=True)
    subprocess.run(['python3', 'scripts/migrate-identity.py'], env=env, check=True)
    subprocess.run([*NODE, 'tests/e2e/identity-sso.mjs'], env=env, check=True)
    # The journal needs an instance without any account: it starts from an empty database.
    subprocess.run(compose + ['down', '-v'], env=env, check=True)
    subprocess.run(compose + ['up', '-d', '--wait', '--wait-timeout', '90'], env=env, check=True)
    subprocess.run(['python3', 'scripts/migrate-identity.py'], env=env, check=True)
    subprocess.run([*NODE, 'tests/e2e/security-log.mjs'], env=env, check=True)
    subprocess.run(compose + ['down', '-v'], env=env, check=True)
    subprocess.run(compose + ['up', '-d', '--wait', '--wait-timeout', '90'], env=env, check=True)
    subprocess.run(['python3', 'scripts/migrate-identity.py'], env=env, check=True)
    subprocess.run([*NODE, 'tests/e2e/account-sessions.mjs'], env=env, check=True)
    subprocess.run(compose + ['down', '-v'], env=env, check=True)
    subprocess.run(compose + ['up', '-d', '--wait', '--wait-timeout', '90'], env=env, check=True)
    subprocess.run(['python3', 'scripts/migrate-identity.py'], env=env, check=True)
    subprocess.run([*NODE, 'tests/e2e/second-factor.mjs'], env=env, check=True)
finally:
    subprocess.run(compose + ['down', '-v'], env=env, check=True)
