#!/usr/bin/env python3
"""Offline operator import from an immutable SQLite backup into an empty PG identity DB.
The source stays read-only. Credentials, hashes and session bytes never reach logs/argv.
"""
import argparse, datetime, io, os, re, sqlite3, subprocess, uuid
from pathlib import Path

TABLES = {
    'users': ('id','email','display_name','password_hash','auth_provider','session_version','role','is_active','failed_login_attempts','locked_until','last_login_at','created_at','updated_at'),
    'oidc_identities': ('issuer','subject','user_id','created_at','last_login_at'),
    'settings': ('key','value'),
    'tower_sessions': ('id','data','expiry_date'),
}

def copy_value(value):
    if value is None:
        return r'\N'
    if isinstance(value, bytes):
        value = r'\x' + value.hex()
    return str(value).replace('\\','\\\\').replace('\t',r'\t').replace('\n',r'\n').replace('\r',r'\r')

def import_snapshot(source, container, database):
    if not re.fullmatch(r'[a-z][a-z0-9_]*', database):
        raise ValueError('Invalid destination database name')
    connection = sqlite3.connect(source.resolve().as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        if connection.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('SQLite integrity check failed')
        rows = {table: connection.execute('SELECT '+','.join(columns)+' FROM '+table).fetchall() for table,columns in TABLES.items()}
    finally:
        connection.close()
    ids=set();emails=set()
    for row in rows['users']:
        if str(uuid.UUID(row[0])) != row[0] or row[0] in ids:
            raise ValueError('Invalid/duplicate source account UUID')
        email=row[1].lower()
        if email in emails:
            raise ValueError('Case-insensitive source email collision')
        ids.add(row[0]);emails.add(email)
        if row[7] not in (0,1) or not row[5]:
            raise ValueError('Invalid source account state')
    for row in rows['tower_sessions']:
        if not isinstance(row[1],bytes) or not isinstance(row[2],str):
            raise ValueError('Unsupported tower-sessions source format')
        datetime.datetime.fromisoformat(row[2].replace('Z','+00:00'))
    out=io.StringIO()
    out.write("BEGIN;\nSELECT pg_advisory_xact_lock(1935897191);\nLOCK TABLE users,settings,oidc_identities,tower_sessions IN ACCESS EXCLUSIVE MODE;\n")
    out.write("DO $$ BEGIN IF EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM oidc_identities) OR EXISTS(SELECT 1 FROM tower_sessions) OR EXISTS(SELECT 1 FROM settings WHERE key NOT IN ('bootstrap_claimed','registration_enabled') OR value <> 'false') THEN RAISE EXCEPTION 'Identity import requires an empty initialized destination'; END IF; END $$;\nDELETE FROM settings;\n")
    for table,columns in TABLES.items():
        out.write('COPY '+table+' ('+','.join(columns)+') FROM STDIN;\n')
        for row in rows[table]:
            row=list(row)
            if table=='users':
                row[1]=row[1].lower();row[7]='true' if row[7] else 'false'
            out.write('\t'.join(copy_value(value) for value in row)+'\n')
        out.write('\\.\n')
        out.write(f"DO $$ BEGIN IF (SELECT count(*) FROM {table}) <> {len(rows[table])} THEN RAISE EXCEPTION 'Identity import count mismatch'; END IF; END $$;\n")
    out.write("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM settings WHERE key='bootstrap_claimed') OR NOT EXISTS(SELECT 1 FROM settings WHERE key='registration_enabled') OR (EXISTS(SELECT 1 FROM users) AND EXISTS(SELECT 1 FROM settings WHERE key='bootstrap_claimed' AND value <> 'true')) THEN RAISE EXCEPTION 'Invalid identity bootstrap settings'; END IF; END $$;\nCOMMIT;\n")
    result=subprocess.run(['docker','exec','-i',container,'psql','-X','-v','ON_ERROR_STOP=1','-U','identity_migrator','-d',database], input=out.getvalue(),text=True,capture_output=True)
    if result.returncode:
        # PostgreSQL COPY diagnostics can contain private values: never print stderr.
        raise RuntimeError('Identity import rejected and rolled back; inspect privately with the operator')
    print('Identity import committed: '+', '.join(f'{name}={len(values)}' for name,values in rows.items()))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,required=True,help='Offline SQLite backup, never the live writable file')
    args=parser.parse_args()
    import_snapshot(args.source, os.environ.get('SCALENGI_IDENTITY_DATABASE_CONTAINER','scalengi-identity-dev-identity-database-1'),os.environ.get('SCALENGI_IDENTITY_DATABASE_NAME','scalengi_identity'))
