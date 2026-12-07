#!/usr/bin/env python3
"""Create local database credentials once; never print or commit them."""
from pathlib import Path
import secrets, os
path = Path('.tools/postgres.env')
path.parent.mkdir(exist_ok=True)
if not path.exists():
    descriptor = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 384)
    with os.fdopen(descriptor, 'w') as stream:
        stream.write('SCALENGI_DB_PASSWORD=' + secrets.token_urlsafe(32) + '\nSCALENGI_APP_PASSWORD=' + secrets.token_urlsafe(32) + '\n')
print('Local database credentials ready in ignored .tools/postgres.env')
