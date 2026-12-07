#!/usr/bin/env python3
"""Actual PostgreSQL parity in an isolated Compose project; never connects to dev DBs."""
from pathlib import Path
import os, subprocess, sys
ROOT=Path(__file__).resolve().parents[1]
os.chdir(ROOT)
subprocess.run(['python3','scripts/prepare-identity-database.py'],check=True)
values=dict(line.split('=',1) for line in Path('.tools/identity-postgres.env').read_text().splitlines() if '=' in line)
env=dict(os.environ)
env['SCALENGI_IDENTITY_DB_PORT']='5460'
compose=['docker','compose','--env-file','.tools/identity-postgres.env','-p','scalengi-identity-test','-f','deploy/compose.identity-database.yml']
try:
    subprocess.run(compose+['up','-d','--wait','--wait-timeout','60'],env=env,check=True)
    env['SCALENGI_IDENTITY_DATABASE_CONTAINER']='scalengi-identity-test-identity-database-1'
    subprocess.run(['python3','scripts/migrate-identity.py'],env=env,check=True)
    env['SCALENGI_IDENTITY_TEST_DATABASE_URL']=f"postgresql://identity_migrator:{values['SCALENGI_IDENTITY_DB_PASSWORD']}@127.0.0.1:5460/scalengi_identity"
    env['SCALENGI_IDENTITY_TEST_APP_DATABASE_URL']=f"postgresql://identity_app:{values['SCALENGI_IDENTITY_APP_PASSWORD']}@127.0.0.1:5460/scalengi_identity"
    subprocess.run(['cargo','test','--locked','--manifest-path','services/identity-api/Cargo.toml','--','--include-ignored'],env=env,check=True)
    subprocess.run(['cargo','build','--locked','--manifest-path','services/identity-api/Cargo.toml'],env=env,check=True)
    subprocess.run(['python3','scripts/test-identity-operations.py'],env=env,check=True)
    subprocess.run(['python3','scripts/test-identity-native.py'],env=env,check=True)
    if '--container' in sys.argv:
        subprocess.run(['docker','build','-t','scalengi-identity-api:postgresql','-f','services/identity-api/Dockerfile','.'],env=env,check=True)
        subprocess.run(['python3','scripts/smoke-identity-container.py'],env=env,check=True)
finally:
    # Fixed test project only; never remove a development volume.
    subprocess.run(compose+['down','-v'],env=env,check=True)
