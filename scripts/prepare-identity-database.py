#!/usr/bin/env python3
"""Local credentials, created once with restrictive permissions; no values printed."""
from pathlib import Path
import os, secrets
path = Path('.tools/identity-postgres.env')
path.parent.mkdir(exist_ok=True)
if not path.exists():
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as out:
        for key in ('SCALENGI_IDENTITY_DB_PASSWORD', 'SCALENGI_IDENTITY_APP_PASSWORD'):
            out.write(key + '=' + secrets.token_urlsafe(32) + '\n')
print('Identity PostgreSQL credentials ready (ignored file)')
