"""Waits for Scalengi, creates the English demo organization once, then prints how to sign in.

Run by setup-demo.sh and start-demo.sh; safe to run again: `python3 .devcontainer/demo.py`.
"""
import json
from pathlib import Path
import time
import urllib.error
import urllib.request

ORGANIZATION = 'Thermalis Industries'
settings = dict(
    line.split('=', 1)
    for line in (Path(__file__).parent / '.env').read_text().splitlines()
    if '=' in line
)
LOCAL = f"http://localhost:{settings.get('SCALENGI_PORT', '8080')}"
ORIGIN = settings['SCALENGI_PUBLIC_ORIGIN']
EMAIL = settings.get('SCALENGI_DEMO_EMAIL', 'admin@scalengi.localhost')
PASSWORD = settings['SCALENGI_DEMO_PASSWORD']
cookies = {}
csrf = None


def call(path, method='GET', body=None):
    """One API call on the local port, as the browser would send it from the public address."""
    global csrf
    headers = {'Origin': ORIGIN, 'Accept': 'application/json'}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    if csrf and method != 'GET':
        headers['X-CSRF-Token'] = csrf
    if cookies:
        # Secure cookies are kept by hand: this script talks plain HTTP to the forwarded port.
        headers['Cookie'] = '; '.join(f'{k}={v}' for k, v in cookies.items())
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(LOCAL + path, data=data, method=method, headers=headers)
    try:
        response = urllib.request.urlopen(request, timeout=120)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        for header in response.headers.get_all('Set-Cookie') or []:
            name, _, rest = header.partition('=')
            cookies[name.strip()] = rest.split(';', 1)[0]
        raw = response.read()
        payload = json.loads(raw) if raw.startswith((b'{', b'[')) else {}
        if response.status != 200:
            raise SystemExit(f'{method} {path}: HTTP {response.status} {raw[:200]!r}')
        csrf = payload.get('csrfToken', csrf)
        return payload


def wait():
    deadline = time.time() + 600
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(LOCAL + '/health/ready', timeout=5) as response:
                if response.status == 200:
                    return
        except OSError:
            pass  # not listening yet: retry
        time.sleep(3)
    raise SystemExit('Scalengi did not start within 10 minutes: run `docker compose logs`.')


def main():
    print('Waiting for Scalengi...')
    wait()
    call('/api/auth/login', 'POST', {'email': EMAIL, 'password': PASSWORD})
    workspace = call('/api/v1/workspace')
    if not any(o['name'] == ORGANIZATION for o in workspace['organizations']):
        print('Loading the demo organization...')
        call('/api/v1/organizations', 'POST', {'name': ORGANIZATION, 'demo': True, 'locale': 'en'})
    port = settings.get('SCALENGI_PORT', '8080')
    print(box([
        f'Scalengi is ready, with the {ORGANIZATION} demo.',
        '',
        f'1. Open      {ORIGIN}',
        f'             (or the Ports tab: port {port}, globe icon)',
        f'2. Email     {EMAIL}',
        f'3. Password  {PASSWORD}',
        '',
        'Show this again:  python3 .devcontainer/demo.py',
    ]))


def box(lines):
    """Frames the sign-in details so they stand out in the terminal log."""
    width = max(len(line) for line in lines)
    edge = '+' + '-' * (width + 4) + '+'
    return '\n'.join(['', edge, *(f'|  {line.ljust(width)}  |' for line in lines), edge, ''])


if __name__ == '__main__':
    main()
