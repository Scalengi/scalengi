#!/usr/bin/env python3
"""Upgrade test: install a previous release, fill it, upgrade to the new images, check.

Usage:
  python3 scripts/test-upgrade.py --from-version 1.0.0 \\
      --core-image <image> --identity-image <image>
  python3 scripts/test-upgrade.py --from-compose <old compose.yml> --core-image ... --identity-image ...

The previous release runs from its own published compose.yml, exactly as an operator
installed it. The script signs in as the first administrator, creates an organization
with the demonstration data, then replaces the images with the new ones and starts the
stack again, as an upgrade does. It then checks that every migration of the new version
is applied, that both services are healthy and that the administrator still sees the
same organization and diagrams. The project and its volumes are removed at the end.

A release that has no previous stable version (1.0.0) has nothing to upgrade from: the
release script skips this test then.
"""
import argparse
import http.cookiejar
import json
import os
import re
import secrets
import subprocess
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROJECT = 'scalengi-upgrade-test'
PORT = os.environ.get('SCALENGI_UPGRADE_PORT', '18290')
BASE = f'http://localhost:{PORT}'
EMAIL = 'admin@scalengi.localhost'
RELEASES = 'https://github.com/Scalengi/scalengi/releases/download'


def compose(files, *args, env=None, capture=False):
    command = ['docker', 'compose', '-p', PROJECT]
    for file in files:
        command += ['-f', str(file)]
    result = subprocess.run(command + list(args), env={**os.environ, 'SCALENGI_PORT': PORT, **(env or {})},
                            check=True, text=True, capture_output=capture, timeout=900)
    return result.stdout if capture else None


class Client:
    """A browser-like HTTP client: one cookie jar, the origin header, the CSRF token."""

    def __init__(self):
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.csrf = None
        self.organization = None

    def call(self, path, method='GET', body=None):
        headers = {'Origin': BASE}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        if self.csrf and method != 'GET':
            headers['X-CSRF-Token'] = self.csrf
        if self.organization:
            headers['X-Organization-Id'] = self.organization
        request = urllib.request.Request(BASE + path, method=method, headers=headers,
                                         data=None if body is None else json.dumps(body).encode())
        try:
            response = self.opener.open(request, timeout=60)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            raw = response.read()
            data = json.loads(raw) if raw and 'json' in response.headers.get('Content-Type', '') else None
            return response.status, data


def initial_password(files):
    """The one-time password the identity service prints on first start."""
    logs = compose(files, 'logs', '--no-log-prefix', 'identity', capture=True)
    match = re.search(r'^\s*Password\s+(\S+)\s*$', logs, re.M)
    if not match:
        raise SystemExit('No initial administrator password in the identity logs')
    return match.group(1)


def sign_in(password):
    client = Client()
    status, session = client.call('/api/auth/login', 'POST', {'email': EMAIL, 'password': password})
    if status != 200:
        raise SystemExit(f'Sign-in refused: {status}')
    client.csrf = session['csrfToken']
    return client


def snapshot(client):
    """What the administrator sees: organizations, then the diagrams of the upgraded one."""
    status, workspace = client.call('/api/v1/workspace')
    assert status == 200, ('workspace', status)
    names = sorted(org['name'] for org in workspace['organizations'])
    status, processes = client.call('/api/v1/processes')
    assert status == 200, ('processes', status)
    return {'organizations': names, 'processes': sorted(p['name'] for p in processes['processes'])}


def drafts(client):
    """The state of each diagram's draft, and how many versions are in force.

    Fails only on what every upgrade must keep: readable drafts, at least one version in
    force, and each approval where it was. A source older than 1.1 has no draft routes
    (None here): its open reviews are closed by the 1.1 migration.
    Older targets without the draft routes are skipped.
    """
    status, processes = client.call('/api/v1/processes?page=1&limit=50')
    assert status == 200, ('processes', status)
    states, in_force = {}, 0
    for process in processes['processes']:
        status, draft = client.call(f"/api/v1/processes/{process['id']}/draft")
        if status == 404:
            return None
        assert status == 200, ('draft', process['name'], status)
        states[process['id']] = draft['state']
        status, history = client.call(f"/api/v1/processes/{process['id']}/history?page=1&limit=10")
        assert status == 200, ('history', process['name'], status)
        in_force += sum(1 for v in history['versions'] if v['supersededAt'] is None)
    assert in_force, 'No version in force'
    return states, in_force


def applied_migrations():
    rows = compose(BOTH, 'exec', '-T', 'database', 'psql', '-U', 'postgres', '-d', 'scalengi', '-Atc',
                   'SELECT version FROM schema_migrations ORDER BY version', capture=True)
    return rows.split()


def main():
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--from-version', help='Previous stable release, for example 1.0.0')
    source.add_argument('--from-compose', type=Path, help='compose.yml of the previous release')
    parser.add_argument('--core-image', required=True)
    parser.add_argument('--identity-image', required=True)
    args = parser.parse_args()

    work = Path(tempfile.mkdtemp(prefix='scalengi-upgrade-'))
    old = work / 'compose.yml'
    if args.from_compose:
        old.write_text(args.from_compose.read_text())
    else:
        urllib.request.urlretrieve(f'{RELEASES}/v{args.from_version}/compose.yml', old)
    # The upgrade replaces only the images, as setting SCALENGI_VERSION does.
    upgrade = work / 'upgrade.yml'
    upgrade.write_text(
        'services:\n'
        f'  core-migrate:\n    image: {args.core_image}\n'
        f'  core:\n    image: {args.core_image}\n'
        f'  identity-migrate:\n    image: {args.identity_image}\n'
        f'  identity:\n    image: {args.identity_image}\n'
    )
    global BOTH
    BOTH = [old, upgrade]
    try:
        print('Installing the previous release', flush=True)
        compose([old], 'up', '-d', '--wait', '--wait-timeout', '180')
        first_password = initial_password([old])
        client = sign_in(first_password)
        new_password = 'Upgrade-' + secrets.token_urlsafe(18) + '-9a'
        status, session = client.call('/api/auth/password', 'POST',
                                      {'currentPassword': first_password, 'newPassword': new_password})
        assert status == 200, ('password', status)
        client.csrf = session['csrfToken']
        status, org = client.call('/api/v1/organizations', 'POST',
                                  {'name': 'Upgrade test', 'demo': True, 'locale': 'en'})
        assert status == 200, ('organization', status)
        client.organization = org['id']
        before = snapshot(client)
        assert before['processes'], 'The demonstration data brought no diagram'
        before_drafts = drafts(client)

        print('Upgrading to the new images', flush=True)
        compose(BOTH, 'up', '-d', '--wait', '--wait-timeout', '180')
        manifest = json.loads((ROOT / 'db/manifest.json').read_text())['migrations']
        expected = sorted(m['version'] for m in manifest)
        assert applied_migrations() == expected, 'The upgrade did not apply every migration in order'
        client = sign_in(new_password)
        client.organization = org['id']
        after = snapshot(client)
        assert after == before, ('Data changed across the upgrade', before, after)
        after_drafts = drafts(client)
        if after_drafts:
            states = after_drafts[0]
            expected_states = before_drafts[0] if before_drafts else dict.fromkeys(states, 'in_progress')
            assert states == expected_states, ('Approvals changed across the upgrade', expected_states, states)
            assert not before_drafts or after_drafts[1] == before_drafts[1], 'Versions in force changed'
        print(f'Upgrade passed: {len(expected)} migrations, {len(after["processes"])} diagrams kept, '
              'administrator signed in with the password set before the upgrade'
              + (f', {after_drafts[1]} versions in force.' if after_drafts else '.'))
    finally:
        subprocess.run(['docker', 'compose', '-p', PROJECT, '-f', str(old), 'down', '-v'],
                       env={**os.environ, 'SCALENGI_PORT': PORT}, capture_output=True, timeout=300)


BOTH = []

if __name__ == '__main__':
    main()
