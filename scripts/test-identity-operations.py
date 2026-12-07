#!/usr/bin/env python3
"""Operator migration/restore proofs on disposable test databases only."""
from pathlib import Path
import hashlib, importlib.util, json, os, sqlite3, subprocess, tempfile, uuid
ROOT=Path(__file__).resolve().parents[1]
container='scalengi-identity-test-identity-database-1'

def sql(database,query):
    result=subprocess.run(['docker','exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','identity_migrator','-d',database],input=query,text=True,capture_output=True)
    if result.returncode: raise RuntimeError('Private test SQL failed')
    return result.stdout.strip()

def digest(database):
    # Private bytes remain in memory; only equality is reported.
    return hashlib.sha256(sql(database,"SELECT json_build_object('users',(SELECT json_agg(u ORDER BY id) FROM users u),'settings',(SELECT json_agg(s ORDER BY key) FROM settings s),'oidc',(SELECT json_agg(o ORDER BY issuer,subject) FROM oidc_identities o));").encode()).hexdigest()

spec=importlib.util.spec_from_file_location('identity_import',ROOT/'scripts/import-identity-sqlite.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
name='identity_import_'+uuid.uuid4().hex
restore='identity_restore_'+uuid.uuid4().hex
bad='identity_invalid_'+uuid.uuid4().hex
env=dict(os.environ,SCALENGI_IDENTITY_DATABASE_CONTAINER=container,SCALENGI_IDENTITY_DATABASE_NAME=name)
try:
    for database in (name,restore,bad): sql('scalengi_identity',f'CREATE DATABASE {database};')
    subprocess.run(['python3','scripts/migrate-identity.py'],env=env,check=True)
    subprocess.run(['python3','scripts/migrate-identity.py'],env=dict(env,SCALENGI_IDENTITY_DATABASE_NAME=bad),check=True)
    with tempfile.TemporaryDirectory(prefix='scalengi-identity-import-') as temp:
        source=Path(temp)/'fixture.sqlite'
        connection=sqlite3.connect(source)
        connection.executescript('''CREATE TABLE users (id,email,display_name,password_hash,auth_provider,session_version,role,is_active,failed_login_attempts,locked_until,last_login_at,created_at,updated_at);
CREATE TABLE settings (key,value); CREATE TABLE oidc_identities (issuer,subject,user_id,created_at,last_login_at);
CREATE TABLE tower_sessions(id,data,expiry_date);''')
        user=str(uuid.uuid4()); hashed='private_test_hash_'+uuid.uuid4().hex
        connection.execute('INSERT INTO users VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',(user,'ADMIN@example.com','Admin\té\n\\',hashed,'both','test_version','admin',1,2,None,123,100,123))
        connection.executemany('INSERT INTO settings VALUES (?,?)',[('bootstrap_claimed','true'),('registration_enabled','false'),('installation_profile','standard')])
        connection.execute('INSERT INTO oidc_identities VALUES (?,?,?,?,?)',('https://id.example.com','opaque_subject',user,100,123))
        connection.execute('INSERT INTO tower_sessions VALUES (?,?,?)',('test_session',b'\x00\x80\xff\x0a','2099-10-10T14:00:00Z'))
        connection.commit(); connection.close()
        os.chmod(source,0o600)
        with sqlite3.connect(source) as invalid:
            invalid.execute("UPDATE users SET role='forbidden_role'")
        try: module.import_snapshot(source,container,bad)
        except RuntimeError: pass
        else: raise AssertionError('Invalid source import was allowed')
        assert sql(bad,'SELECT count(*) FROM users;')=='0'
        assert sql(bad,"SELECT value FROM settings WHERE key='bootstrap_claimed';")=='false'
        with sqlite3.connect(source) as valid:
            valid.execute("UPDATE users SET role='admin'")
        module.import_snapshot(source,container,name)
        assert sql(name,"SELECT id FROM users;")==user
        assert sql(name,"SELECT password_hash FROM users;")==hashed
        assert sql(name,"SELECT email FROM users;")=='admin@example.com'
        assert sql(name,"SELECT encode(data,'hex') FROM tower_sessions;")=='0080ff0a'
        before=digest(name)
        try: module.import_snapshot(source,container,name)
        except RuntimeError: pass
        else: raise AssertionError('Nonempty import was allowed')
        assert digest(name)==before
        dump=subprocess.run(['docker','exec',container,'pg_dump','-U','identity_migrator','-d',name,'--format=custom','--no-owner','--no-privileges'],capture_output=True,check=True).stdout
        result=subprocess.run(['docker','exec','-i',container,'pg_restore','-U','identity_migrator','-d',restore,'--no-owner','--no-privileges','--exit-on-error'],input=dump,capture_output=True)
        assert result.returncode==0
        assert digest(restore)==before
        assert sql(restore,"SELECT encode(data,'hex') FROM tower_sessions;")=='0080ff0a'
        sql(restore,'DELETE FROM tower_sessions;')
        assert sql(restore,'SELECT count(*) FROM tower_sessions;')=='0'
        assert digest(restore)==before
        print('Identity operator proofs: UUID/hash/OIDC/settings/session bytes, invalid/nonempty import rollback, pg_dump/restore, restored sessions invalidated')
finally:
    for database in (name,restore,bad): sql('scalengi_identity',f'DROP DATABASE IF EXISTS {database} WITH (FORCE);')
