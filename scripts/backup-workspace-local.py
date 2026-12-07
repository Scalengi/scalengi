#!/usr/bin/env python3
"""Consistent local backup while both writers are stopped. Never restores a live DB."""
from pathlib import Path
import datetime, hashlib, json, os, socket, sqlite3, subprocess
for port in (8090,8788):
    with socket.socket() as connection:
        if connection.connect_ex(('127.0.0.1',port)) == 0:
            raise SystemExit('Stop both local API writers before taking a coherent backup')
folder=Path('.tools/backups')/('identity-postgresql-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
folder.mkdir(parents=True,mode=0o700)
old_mask=os.umask(0o077)
try:
    business=folder/'workspace.dump'
    with business.open('wb') as out:
        subprocess.run(['docker','exec','scalengi-workspace-dev-database-1','pg_dump','-U','scalengi_migrator','-d','scalengi','--format=custom','--no-owner','--no-privileges'],stdout=out,check=True)
    source=Path('.tools/identity-workspace-dev.sqlite').resolve()
    if source.exists():
        with sqlite3.connect(source.as_uri()+'?mode=ro',uri=True) as incoming, sqlite3.connect(folder/'identity-source.sqlite') as backup:
            incoming.backup(backup)
    # Once cut over, include durable PostgreSQL identity too.
    if os.environ.get('SCALENGI_BACKUP_IDENTITY_POSTGRES')=='true':
        with (folder/'identity.dump').open('wb') as out:
            subprocess.run(['docker','exec','scalengi-identity-dev-identity-database-1','pg_dump','-U','identity_migrator','-d','scalengi_identity','--format=custom','--no-owner','--no-privileges'],stdout=out,check=True)
    manifest={'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'writersStopped':True,'files':{path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in folder.iterdir()}}
    (folder/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
finally:
    os.umask(old_mask)
print('Coherent local backup: '+str(folder))
