#!/usr/bin/env python3
"""Start the platform-owned Rust identity service on its migrated PostgreSQL database."""
from pathlib import Path
import hashlib, json, os
values=dict(line.split('=',1) for line in Path('.tools/identity-postgres.env').read_text().splitlines() if '=' in line)
binary=Path('services/identity-api/target/debug/scalengi-identity-api').resolve()
if not binary.is_file(): raise SystemExit('Build services/identity-api with cargo build --locked first')
port=os.environ.get('SCALENGI_IDENTITY_DB_PORT','5461')
env=dict(os.environ,SCALENGI_AUTH_BIND='127.0.0.1:8788',SCALENGI_AUTH_DATABASE_URL=f"postgresql://identity_app:{values['SCALENGI_IDENTITY_APP_PASSWORD']}@127.0.0.1:{port}/scalengi_identity",SCALENGI_AUTH_ALLOWED_ORIGINS='http://127.0.0.1:8090',SCALENGI_AUTH_COOKIE_SECURE='false',RUST_LOG='warn')
env.pop('SCALENGI_AUTH_DATABASE_PATH',None)
Path('.tools/identity-artifact.json').write_text(json.dumps({'implementation':'services/identity-api','version':'0.1.0','sha256':hashlib.sha256(binary.read_bytes()).hexdigest(),'storage':'PostgreSQL'}))
os.execvpe(str(binary),[str(binary)],env)
