#!/usr/bin/env python3
"""Real immutable/local images, isolated databases and HTTPS. Never deploys a user stack."""
from pathlib import Path
import argparse, http.cookiejar, json, os, re, secrets, ssl, subprocess, time, urllib.request, urllib.error
ROOT=Path(__file__).resolve().parents[1]
WORK=ROOT/'.tools/stack-review'
REPORT=ROOT/'reports/stack'
PROJECT='scalengi-stack-review'
BASE='https://127.0.0.1:18443'
VERSION=(ROOT/'VERSION').read_text().strip()
PG='postgres:18.7-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5'
PROXY='nginx:1.29.8-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de'

class Stack:
    def __init__(self, core=None, identity=None, build=True):
        WORK.mkdir(parents=True,exist_ok=True,mode=0o700)
        WORK.chmod(0o700)
        REPORT.mkdir(parents=True,exist_ok=True)
        self.secrets=[secrets.token_hex(32) for _ in range(5)]
        self.setup_token=secrets.token_hex(32)
        self.secrets.append(self.setup_token)
        self.core=core or 'scalengi-review/core:'+VERSION
        self.identity=identity or 'scalengi-review/identity:'+VERSION
        self.build=build
        for image in (self.core,self.identity):
            if not build and not re.fullmatch(r'ghcr\.io/[a-z0-9_./-]+@sha256:[a-f0-9]{64}',image):
                raise ValueError('Release recipes require exact GHCR digests')
        self.compose=['docker','compose','-p',PROJECT,'-f',str(WORK/'compose.json')]
    def run(self,args,**kwargs):
        with (WORK/'commands.log').open('ab') as log:
            start=log.tell()
            result=subprocess.run(args,cwd=ROOT,stdout=log,stderr=subprocess.STDOUT,**kwargs)
        if result.returncode and args[:2]==['docker','build']:
            # An image build handles no secret: its end tells why a dependency update fails.
            print('\n'.join((WORK/'commands.log').read_bytes()[start:].decode(errors='replace').splitlines()[-60:]),flush=True)
        if result.returncode: raise RuntimeError(f'Isolated stack command failed: {args[0]} {args[1]} (private log in .tools/stack-review)')
    def prepare(self):
        dbpw,apppw,idpw,idapppw=self.secrets[:4]
        self.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout',str(WORK/'ca-key.pem'),'-out',str(WORK/'ca.pem'),'-subj','/CN=Scalengi disposable CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign'])
        self.run(['openssl','req','-new','-newkey','rsa:2048','-nodes','-keyout',str(WORK/'key.pem'),'-out',str(WORK/'server.csr'),'-subj','/CN=proxy'])
        (WORK/'leaf.ext').write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:proxy\n')
        self.run(['openssl','x509','-req','-in',str(WORK/'server.csr'),'-CA',str(WORK/'ca.pem'),'-CAkey',str(WORK/'ca-key.pem'),'-CAcreateserial','-out',str(WORK/'cert.pem'),'-days','2','-sha256','-extfile',str(WORK/'leaf.ext')])
        (WORK/'key.pem').chmod(0o644)
        (WORK/'ca-key.pem').chmod(0o600)
        (WORK/'ca.pem').chmod(0o644)
        (WORK/'cert.pem').chmod(0o644)
        (WORK/'nginx.conf').write_text('''pid /tmp/nginx.pid;
error_log /dev/stderr warn;
events { worker_connections 256; }
http {
  access_log off;
  server_tokens off;
  client_body_temp_path /tmp/client;
  proxy_temp_path /tmp/proxy;
  fastcgi_temp_path /tmp/fastcgi;
  uwsgi_temp_path /tmp/uwsgi;
  scgi_temp_path /tmp/scgi;
  server {
    listen 8443 ssl;
    ssl_certificate /etc/nginx/cert.pem;
    ssl_certificate_key /etc/nginx/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=31536000" always;
    client_max_body_size 6m;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_buffering off;
    location = /api/auth/register { proxy_pass http://identity:8788; }
    location /api/admin/ { proxy_pass http://identity:8788; }
    resolver 127.0.0.11 ipv6=off valid=10s;
    location / {
      set $upstream http://core:4000;
      proxy_pass $upstream;
    }
  }
  server {
    listen 8444 ssl;
    ssl_certificate /etc/nginx/cert.pem;
    ssl_certificate_key /etc/nginx/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    location / { proxy_pass http://identity:8788; }
  }
}
''')
        def bind(source,target): return str(source)+':'+target+':ro'
        def service(image,**kwargs): return dict(image=image,read_only=True,cap_drop=['ALL'],security_opt=['no-new-privileges:true'],tmpfs=['/tmp:size=64m,mode=1777'],mem_limit='768m',pids_limit=128,**kwargs)
        def db(user,password,name,appkey,apppass,init):
            return service(PG,user='70:70',environment={'POSTGRES_USER':user,'POSTGRES_PASSWORD':password,'POSTGRES_DB':name,appkey:apppass},volumes=[name+':/var/lib/postgresql',bind(ROOT/init,'/docker-entrypoint-initdb.d/000-init.sql')],healthcheck={'test':['CMD-SHELL',f'pg_isready -h 127.0.0.1 -U {user} -d {name}'],'interval':'2s','timeout':'3s','retries':45})
        database=db('scalengi_migrator',dbpw,'scalengi','SCALENGI_APP_PASSWORD',apppw,'deploy/init-database.sql')
        database['tmpfs'].append('/var/run/postgresql:size=8m,mode=1777')
        for m in json.loads((ROOT/'db/manifest.json').read_text())['migrations']:
            database['volumes'].append(bind(ROOT/'db/migrations'/m['file'],'/docker-entrypoint-initdb.d/'+m['file']))
        database['volumes'].append(bind(ROOT/'deploy/init-migration-checksums.sql','/docker-entrypoint-initdb.d/999-checksums.sql'))
        identitydb=db('identity_migrator',idpw,'scalengi_identity','SCALENGI_IDENTITY_APP_PASSWORD',idapppw,'deploy/init-identity-database.sql')
        identitydb['tmpfs'].append('/var/run/postgresql:size=8m,mode=1777')
        services={'database':database,'identity-database':identitydb,
          'identity':service(self.identity,environment={'SCALENGI_AUTH_BIND':'0.0.0.0:8788','SCALENGI_AUTH_COOKIE_SECURE':'true','SCALENGI_AUTH_ALLOWED_ORIGINS':BASE,'SCALENGI_AUTH_BOOTSTRAP_TOKEN':self.setup_token,'SCALENGI_AUTH_DATABASE_URL':f'postgresql://identity_app:{idapppw}@identity-database/scalengi_identity'}),
          'core':service(self.core,environment={'NODE_ENV':'test','DATABASE_URL':f'postgresql://scalengi_app:{apppw}@database/scalengi','IDENTITY_URL':'https://proxy:8444','PUBLIC_ORIGIN':BASE,'TRUSTED_PROXY_IPS':'172.31.94.10','RUST_LOG':'scalengi_core_api=info','SSL_CERT_FILE':'/app/test-ca.pem'},volumes=[bind(WORK/'ca.pem','/app/test-ca.pem')]),
          'proxy':service(PROXY,user='101:101',entrypoint=['nginx','-g','daemon off;'],ports=['127.0.0.1:18443:8443'],volumes=[bind(WORK/'nginx.conf','/etc/nginx/nginx.conf'),bind(WORK/'key.pem','/etc/nginx/key.pem'),bind(WORK/'cert.pem','/etc/nginx/cert.pem')],networks={'default':{'ipv4_address':'172.31.94.10'}})}
        # Same image/configuration, but without the synthetic CA: startup must refuse its peer.
        untrusted=dict(services['core'])
        untrusted['environment']=dict(untrusted['environment'])
        untrusted['environment'].pop('SSL_CERT_FILE')
        untrusted.pop('volumes')
        services['core-untrusted']=untrusted
        (WORK/'compose.json').write_text(json.dumps({'services':services,'volumes':{'scalengi':{},'scalengi_identity':{}},'networks':{'default':{'ipam':{'config':[{'subnet':'172.31.94.0/24'}]}}}},indent=2))
        (WORK/'compose.json').chmod(0o600)
    def __enter__(self):
        self.prepare()
        try:
            if self.build:
                for image,file in [(self.core,'services/core-api/Dockerfile'),(self.identity,'services/identity-api/Dockerfile')]:
                    print('Building isolated recipe image: '+image,flush=True)
                    self.run(['docker','build','-t',image,'-f',file,'.'],timeout=1800)
            else:
                for image in (self.core,self.identity): self.run(['docker','pull',image],timeout=300)
            self.run(self.compose+['up','-d','--wait','--wait-timeout','120','database','identity-database'])
            env=dict(os.environ,SCALENGI_IDENTITY_DATABASE_CONTAINER=PROJECT+'-identity-database-1')
            self.run(['python3','scripts/migrate-identity.py'],env=env)
            self.run(self.compose+['up','-d','--wait','--wait-timeout','120','identity'])
            self.run(self.compose+['up','-d','proxy'])
            self.run(self.compose+['up','-d','--wait','--wait-timeout','120','core'])
            self.run(self.compose+['up','-d','core-untrusted'])
            self.context=ssl.create_default_context(cafile=str(WORK/'ca.pem'))
            for _ in range(40):
                try:
                    if self.request('/health/ready')[0]==200: return self
                except (OSError,urllib.error.URLError): pass  # not ready yet: retry
                time.sleep(1)
            raise RuntimeError('HTTPS stack not ready')
        except BaseException:
            self.__exit__(None,None,None)
            raise
    def client(self):
        return urllib.request.build_opener(urllib.request.HTTPSHandler(context=self.context),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def request(self,path,method='GET',body=None,client=None,headers=None):
        h={'Origin':BASE,**(headers or {})}
        if body is not None:h['Content-Type']='application/json'
        req=urllib.request.Request(BASE+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=method)
        try: response=(client or self.client()).open(req,timeout=15)
        except urllib.error.HTTPError as error: response=error
        with response:
            raw=response.read();content=response.headers.get('Content-Type','')
            return response.status,(json.loads(raw) if 'application/json' in content and raw else raw.decode()),response.headers
    def smoke(self):
        print('Verifying real identity, HTTPS, organization isolation and logout',flush=True)
        for _ in range(40):
            state=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .State}}',PROJECT+'-core-untrusted-1'],text=True))
            if state['Status']=='exited':break
            time.sleep(.25)
        else:raise RuntimeError('Identity TLS trust rejection was not proved')
        assert state['ExitCode']==1,'Untrusted identity certificate must prevent startup'
        logs=subprocess.check_output(self.compose+['logs','--no-log-prefix','core-untrusted'],text=True)
        events=[]
        for line in logs.splitlines():
            try:events.append(json.loads(line))
            except json.JSONDecodeError:pass  # plain text log lines are skipped
        assert any(event.get('fields',{}).get('code')=='IDENTITY_UNAVAILABLE' for event in events),'Expected bounded TLS trust failure code'
        password='Fixture!'+secrets.token_hex(16)+'A9';self.secrets.append(password)
        alice=self.client();bob=self.client()
        def register(client,name):
            status,data,headers=self.request('/api/auth/register','POST',{'email':name+'@scalengi.invalid','displayName':'Recette '+name,'password':password,'setupToken':self.setup_token},client)
            assert status==200,('register',status)
            assert 'Secure' in headers['Set-Cookie'] and 'HttpOnly' in headers['Set-Cookie']
            self.secrets.extend([data['csrfToken'],headers['Set-Cookie'].split(';')[0]])
            return data
        a=register(alice,'alice')
        h={'X-CSRF-Token':a['csrfToken']}
        assert self.request('/api/admin/settings/registration','PATCH',{'enabled':True},alice,h)[0]==200
        b=register(bob,'bob')
        # Authenticate through Core's real provider relay as a browser does.
        status,login,_=self.request('/api/auth/login','POST',{'email':'alice@scalengi.invalid','password':password},alice)
        assert status==200
        h={'X-CSRF-Token':login['csrfToken']}
        self.secrets.append(login['csrfToken'])
        assert self.request('/api/v1/workspace',client=alice)[0]==200
        assert self.request('/api/v1/workspace',client=bob)[0]==200
        status,org,_=self.request('/api/v1/organizations','POST',{'name':'Stack recette','metamodel':'empty'},alice,h)
        assert status==200,('organization',status)
        tenant={'X-Organization-Id':org['id'],**h}
        assert self.request('/api/v1/catalogs','POST',{'name':'Catalogue recette','libraryKeys':['bpmn']},alice,tenant)[0]==200
        assert self.request('/api/v1/catalogs',client=alice,headers=tenant)[0]==200
        assert self.request('/api/v1/catalogs',client=bob,headers={'X-Organization-Id':org['id']})[0] in (403,404)
        assert self.request('/api/v1/catalogs','POST',{'name':'Refus','libraryKeys':[]},alice,{'X-Organization-Id':org['id']})[0]==403
        assert self.request('/api/v1/workspace')[0]==401
        assert self.request('/api/auth/logout','POST',{},bob,{'X-CSRF-Token':b['csrfToken']})[0]==204
        assert self.request('/api/v1/workspace',client=bob)[0]==401
        request=urllib.request.Request(BASE+'/api/v1/workspace');
        for handler in alice.handlers:
            if isinstance(handler,urllib.request.HTTPCookieProcessor): handler.cookiejar.add_cookie_header(request)
        cookie=request.get_header('Cookie');assert cookie
        self.secrets.append(cookie)
        (REPORT/'result.json').write_text(json.dumps({'passed':True,'platformVersion':VERSION,'core':self.core,'identity':self.identity,'checks':['HTTPS','HTTPS-identity','untrusted-CA-rejected','real-login','secure-cookie','tenant-isolation','CSRF','logout-revocation']},indent=2)+'\n')
        return {'cookie':cookie,'organization':org['id']}
    def __exit__(self,*args):
        try:
            logs=subprocess.run(self.compose+['logs','--no-color'],cwd=ROOT,capture_output=True,text=True).stdout
            for value in self.secrets:logs=logs.replace(value,'[REDACTED]')
            (REPORT/'services.log').write_text(logs)
        finally:
            self.run(self.compose+['down','--volumes','--remove-orphans'],timeout=120)
            for file in ['compose.json','key.pem','ca-key.pem','server.csr','leaf.ext','ca.srl','ca.pem','cert.pem','users.acl']: (WORK/file).unlink(missing_ok=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--core-image');parser.add_argument('--identity-image');args=parser.parse_args()
    assert bool(args.core_image)==bool(args.identity_image),'Supply both candidate images'
    with Stack(args.core_image,args.identity_image,build=not args.core_image) as stack: stack.smoke()
    print('Isolated HTTPS image recipe passed; test volumes removed')
