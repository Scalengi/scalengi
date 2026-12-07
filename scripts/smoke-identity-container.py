#!/usr/bin/env python3
"""Read-only non-root identity packaging proof against the disposable PG database."""
import json,os,subprocess,tempfile,time,urllib.error,urllib.request
from pathlib import Path
values=dict(line.split('=',1) for line in Path('.tools/identity-postgres.env').read_text().splitlines() if '=' in line)
name='scalengi-identity-container-test'
with tempfile.TemporaryDirectory(prefix='scalengi-identity-container-') as folder:
    path=Path(folder)/'runtime.env'
    path.write_text('SCALENGI_AUTH_BIND=0.0.0.0:8788\nSCALENGI_AUTH_DATABASE_URL=postgresql://identity_app:'+values['SCALENGI_IDENTITY_APP_PASSWORD']+'@identity-database:5432/scalengi_identity\nSCALENGI_AUTH_ALLOWED_ORIGINS=https://app.example.com\nRUST_LOG=error\n')
    os.chmod(path,0o600)
    subprocess.run(['docker','run','--detach','--name',name,'--network','scalengi-identity-test_default','--env-file',str(path),'--read-only','--cap-drop=ALL','--security-opt','no-new-privileges:true','--pids-limit','100','--memory','256m','-p','127.0.0.1:8793:8788','scalengi-identity-api:postgresql'],check=True,stdout=subprocess.DEVNULL)
    try:
        for _ in range(80):
            try:
                with urllib.request.urlopen('http://127.0.0.1:8793/health',timeout=2) as response:
                    if response.status==200: break
            except (OSError,urllib.error.URLError): pass  # not listening yet: retry
            time.sleep(.1)
        else: raise RuntimeError('Identity image health failed')
        info=json.loads(subprocess.check_output(['docker','inspect',name]))[0]
        assert info['Config']['User']=='10001:10001' and info['HostConfig']['ReadonlyRootfs']
        # Distroless image: no shell, no Node, no Cargo to start at all.
        for tool in ('sh','node','cargo'):
            if subprocess.run(['docker','exec',name,tool,'--version'],capture_output=True).returncode==0: raise RuntimeError(f'Identity image ships {tool}')
        subprocess.run(['docker','exec',name,'scalengi-identity-api','--healthcheck'],check=True)
        subprocess.run(['docker','stop','--time','8',name],check=True,stdout=subprocess.DEVNULL)
        info=json.loads(subprocess.check_output(['docker','inspect',name]))[0]
        assert info['State']['ExitCode']==0
        print('Identity image: UID 10001, read-only, no shell/Node/Cargo, SQL-backed health, clean SIGTERM')
    finally:
        subprocess.run(['docker','rm','-f',name],check=True,stdout=subprocess.DEVNULL)
