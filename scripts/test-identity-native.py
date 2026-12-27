#!/usr/bin/env python3
"""Two actual Rust processes: shared sessions, account isolation, revocation and bounded local latency."""
from pathlib import Path
import concurrent.futures, json, os, subprocess, time, urllib.error, urllib.request
root=Path(__file__).resolve().parents[1]
origin='http://127.0.0.1:8790'
ports=(8791,8792)
processes=[]
password='Aa1!'+__import__('secrets').token_urlsafe(32)
setup_token=__import__('secrets').token_urlsafe(32)

def request(port,path,method='GET',body=None,session=None):
    headers={'Origin':origin}
    if session:
        headers.update({'Cookie':session['cookie'],'x-csrf-token':session['csrf']})
    data=None
    if body is not None:
        data=json.dumps(body).encode();headers['Content-Type']='application/json'
    try:
        response=urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{port}'+path,data=data,headers=headers,method=method),timeout=8)
    except urllib.error.HTTPError as error: response=error
    with response:
        raw=response.read();value=json.loads(raw) if raw and raw[:1]==b'{' else None
        return response.status,dict(response.headers),value

def session(response):
    status,headers,value=response
    assert status==200
    return {'cookie':headers['set-cookie' if 'set-cookie' in headers else 'Set-Cookie'].split(';',1)[0],'csrf':value['csrfToken'],'id':value['user']['id']}

try:
    for port in ports:
        env=dict(os.environ,SCALENGI_AUTH_DATABASE_URL=os.environ['SCALENGI_IDENTITY_TEST_APP_DATABASE_URL'],SCALENGI_AUTH_BIND=f'127.0.0.1:{port}',SCALENGI_AUTH_ALLOWED_ORIGINS=origin,SCALENGI_AUTH_COOKIE_SECURE='false',SCALENGI_AUTH_BOOTSTRAP_TOKEN=setup_token,RUST_LOG='error')
        process=subprocess.Popen([str(root/os.environ.get('CARGO_TARGET_DIR','target')/'debug/scalengi-identity-api')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        processes.append(process)
        for _ in range(80):
            if process.poll() is not None: raise RuntimeError('Native identity failed to start')
            try:
                if request(port,'/health')[0]==200: break
            except (OSError,urllib.error.URLError): pass  # not listening yet: retry
            time.sleep(.1)
        else: raise RuntimeError('Native identity startup timeout')
    assert request(8791,'/api/auth/register','POST',{'email':'anonymous@example.com','displayName':'Anonymous','password':password})[0]==403
    admin=session(request(8791,'/api/auth/register','POST',{'email':'native_admin@example.com','displayName':'Native admin','password':password,'setupToken':setup_token}))
    assert request(8792,'/api/auth/me',session=admin)[0]==200
    created=request(8792,'/api/admin/users','POST',{'email':'native_member@example.com','displayName':'Native member','password':password,'role':'member','authProvider':'local'},admin)
    assert created[0]==201
    member=session(request(8791,'/api/auth/login','POST',{'email':'native_member@example.com','password':password}))
    assert member['id']!=admin['id']
    assert request(8792,'/api/admin/users',session=member)[0]==403
    listed=request(8791,'/api/admin/users',session=admin)
    assert listed[0]==200 and len(listed[2]['users'])==2
    assert 'passwordHash' not in json.dumps(listed[2])
    def read(index):
        started=time.perf_counter()
        response=request(ports[index%2],'/api/auth/me',session=admin if index%3 else member)
        assert response[0]==200
        return (time.perf_counter()-started)*1000
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
        latency=sorted(executor.map(read,range(80)))
    assert request(8792,'/api/admin/users/'+member['id'],'PATCH',{'isActive':False},admin)[0]==200
    assert request(8791,'/api/auth/me',session=member)[0]==401
    assert request(8791,'/api/auth/me',session=admin)[0]==200
    assert request(8792,'/api/auth/logout','POST',session=admin)[0]==204
    expired=request(8791,'/api/auth/me',session=admin)
    assert expired[0]==401
    header=expired[1].get('set-cookie',expired[1].get('Set-Cookie',''))
    assert 'HttpOnly' in header and 'SameSite=Lax' in header
    print(f'Native identity: two Rust processes, two accounts, shared sessions, admin isolation/revocation/logout; 80 reads, concurrency 8, p95={latency[75]:.1f}ms (local diagnostic only)')
finally:
    for process in processes:
        process.terminate()
    for process in processes:
        assert process.wait(timeout=8)==0,'Native identity did not shut down cleanly'
