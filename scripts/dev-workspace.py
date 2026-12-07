#!/usr/bin/env python3
"""Local workspace API. Start identity separately; no automatic account/credential creation.

SCALENGI_EDITION=full serves the platform with Telemetry (ADR 0031): build
`services/extensions/telemetry` and its interface with
`pnpm --filter @scalengi/telemetry-web build`; the shell loads it at run time.
SCALENGI_EDITION=core serves the open core edition (ADR 0030): build it with
`pnpm --filter @scalengi/web build:core` and
`cargo build --locked --manifest-path services/core-api/Cargo.toml --no-default-features --target-dir .tools/core-edition`.
"""
from pathlib import Path
import os, sys
values = dict((line.split('=', 1) for line in Path('.tools/postgres.env').read_text().splitlines() if '=' in line))
env = dict(os.environ)
core = env.get('SCALENGI_EDITION') == 'core'
full = env.get('SCALENGI_EDITION') == 'full'
port = env.get('SCALENGI_DB_PORT', '5459')
env.update({'DATABASE_URL': f"postgresql://scalengi_app:{values['SCALENGI_APP_PASSWORD']}@127.0.0.1:{port}/scalengi", 'IDENTITY_URL': 'http://127.0.0.1:8788', 'PUBLIC_ORIGIN': 'http://127.0.0.1:8090', 'WEB_ROOT': str(Path('apps/web/dist-core' if core else 'apps/web/dist').resolve()), 'NODE_ENV': 'development', 'HOST': '127.0.0.1', 'PORT': '8090', 'LOG_LEVEL': 'warn'})
binary = str(Path('.tools/core-edition/debug/scalengi-core-api' if core else 'services/extensions/telemetry/target/debug/scalengi-full-api' if full else 'services/core-api/target/debug/scalengi-core-api').resolve())
if not Path(binary).is_file():
    raise SystemExit('Build the native Rust API before starting the workspace')
if full:
    env['TELEMETRY_WEB_ROOT'] = str(Path('services/extensions/telemetry/web/dist').resolve())
env['RUST_LOG'] = 'warn'
os.execvpe(binary, [binary], env)
