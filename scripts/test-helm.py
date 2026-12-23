#!/usr/bin/env python3
"""Install the Helm chart on a throwaway k3s cluster and check what the guide promises.

Usage:
  python3 scripts/test-helm.py --from-tag 1.2.0 --tag 1.3.0
  python3 scripts/test-helm.py --tag 1.3.0 --keep      # leaves the first installation running

The cluster is one container. The images are pulled from the registry, except those
given with --load, copied from the local Docker. In a namespace held at the `restricted`
Pod Security level, the script:

1. installs --from-tag, opens Scalengi over HTTPS through the cluster's own Traefik, signs
   in as the first administrator and creates an organization with the demonstration data;
2. upgrades to --tag, then uninstalls and installs again: secrets and data are kept;
3. installs with an external PostgreSQL server: no database is deployed.

Needs Docker and Helm (scripts/install-helm.sh). Nothing outside the container changes: the
kubeconfig is a temporary file.
"""
import argparse
import base64
import http.client
import http.cookiejar
import importlib.util
import json
import os
import re
import secrets
import shutil
import ssl
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHART = ROOT / 'deploy/helm/scalengi'
K3S = 'rancher/k3s:v1.37.4-k3s1'
NODE = 'scalengi-helm-test'
PORT = os.environ.get('SCALENGI_HELM_PORT', '18445')
URL = f'https://localhost:{PORT}'
HELM = shutil.which('helm', path=f'{ROOT / ".tools"}{os.pathsep}{os.environ["PATH"]}')
WORK = Path(tempfile.mkdtemp(prefix='scalengi-helm-'))

spec = importlib.util.spec_from_file_location('upgrade', ROOT / 'scripts/test-upgrade.py')
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)


class Client(upgrade.Client):
    """The upgrade test's client, over the self-signed certificate of the cluster."""

    def __init__(self):
        super().__init__()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            urllib.request.HTTPSHandler(context=ssl._create_unverified_context()))


upgrade.BASE, upgrade.Client = URL, Client


def run(*args, stdin=None, check=True, timeout=1200):
    result = subprocess.run(args, input=stdin, text=True, capture_output=True, timeout=timeout,
                            env={**os.environ, 'KUBECONFIG': str(WORK / 'kubeconfig')})
    if check and result.returncode:
        raise SystemExit(f'{" ".join(map(str, args[:6]))}…\n{result.stdout}\n{result.stderr}')
    return result


def kubectl(*args, **options):
    return run('docker', 'exec', '-i', NODE, 'kubectl', *args, **options)


def until(what, probe, seconds=600):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if probe():
            return
        time.sleep(2)
    raise SystemExit(f'Timed out waiting for {what}')


def start_cluster(load):
    run('docker', 'run', '-d', '--name', NODE, '--privileged', '--tmpfs', '/run',
        '-p', f'127.0.0.1:{PORT}:443', '-p', '127.0.0.1::80', '-p', '127.0.0.1::6443',
        K3S, 'server', '--disable=metrics-server')
    config = '/etc/rancher/k3s/k3s.yaml'
    until('the cluster', lambda: kubectl('get', 'nodes', check=False).stdout.count(' Ready ') == 1)
    api = run('docker', 'port', NODE, '6443').stdout.strip()
    text = run('docker', 'exec', NODE, 'cat', config).stdout
    (WORK / 'kubeconfig').write_text(text.replace('127.0.0.1:6443', api))
    (WORK / 'kubeconfig').chmod(0o600)
    for image in load:
        saved = subprocess.Popen(['docker', 'save', image], stdout=subprocess.PIPE)
        subprocess.run(['docker', 'exec', '-i', NODE, 'ctr', '-n', 'k8s.io', 'images', 'import', '-'],
                       stdin=saved.stdout, check=True, capture_output=True, timeout=600)
        assert saved.wait() == 0, image
    until('Traefik', lambda: kubectl('-n', 'kube-system', 'get', 'deploy', 'traefik', '-o',
                                     'jsonpath={.status.readyReplicas}', check=False).stdout == '1')


def namespace(name):
    kubectl('create', 'namespace', name)
    kubectl('label', 'namespace', name, 'pod-security.kubernetes.io/enforce=restricted')


def helm(action, name, *settings):
    """The command of the guide, and its --wait."""
    run(HELM, action, 'scalengi', str(CHART), '--namespace', name, '--set', f'url={URL}',
        '--wait', '--timeout', '15m', *settings)


def secret(name):
    return json.loads(kubectl('-n', name, 'get', 'secret', 'scalengi', '-o', 'json').stdout)['data']


def field(name, kind, path):
    return kubectl('-n', name, 'get', kind, '-o', f'jsonpath={path}').stdout


def first_sign_in(name):
    logs = kubectl('-n', name, 'logs', 'deployment/scalengi-identity').stdout
    password = re.search(r'^\s*Password\s+(\S+)\s*$', logs, re.M).group(1)
    until('the address', answers)
    client = upgrade.sign_in(password)
    chosen = 'Cluster-' + secrets.token_urlsafe(18) + '-9a'
    status, session = client.call('/api/auth/password', 'POST',
                                  {'currentPassword': password, 'newPassword': chosen})
    assert status == 200, ('password', status)
    client.csrf = session['csrfToken']
    return client, chosen


def answers():
    try:
        return Client().call('/health/ready')[0] == 200
    except OSError:
        return False


def check_redirect():
    host, port = run('docker', 'port', NODE, '80').stdout.strip().split(':')
    connection = http.client.HTTPConnection(host, int(port), timeout=10)
    connection.request('GET', '/catalog', headers={'Host': 'localhost'})
    response = connection.getresponse()
    assert (response.status, response.getheader('Location')) == (308, f'{URL}/catalog') \
        or (response.status, response.getheader('Location')) == (301, f'{URL}/catalog'), \
        ('redirect', response.status, response.getheader('Location'))


def check_client_address(password):
    """The Core sees the address Traefik forwards, not the address of Traefik itself; with
    the traffic policy of the guide, it is the address of the person."""
    def seen():
        until('the address', answers)
        status, sessions = upgrade.sign_in(password).call('/api/auth/sessions')
        assert status == 200, ('sessions', status)
        return next(s for s in sessions['sessions'] if s['current'])['clientAddress']

    pods = field('kube-system', 'pods', "{range .items[*]}{.metadata.name}={.status.podIP} {end}")
    controller = re.search(r'\btraefik-\w+-\w+=(\S+)', pods).group(1)
    hidden = seen()
    assert hidden != controller, ('The Core took the ingress controller for the client', hidden)
    kubectl('-n', 'kube-system', 'patch', 'service', 'traefik', '-p', '{"spec":{"externalTrafficPolicy":"Local"}}')
    pod_network = controller.rsplit('.', 1)[0] + '.'
    until('the address of the person', lambda: not seen().startswith(pod_network), 120)
    print(f'  ingress controller {controller}, client {hidden}, then {seen()} with externalTrafficPolicy: Local')


def check_isolation(name):
    """Another namespace reaches neither the database nor the identity service."""
    image = field(name, 'statefulset/scalengi-database', '{.spec.template.spec.containers[0].image}')
    probe = ' '.join(f'if timeout 4 bash -c "</dev/tcp/{service}.{name}/{port}" 2>/dev/null; then echo open; else echo closed; fi;'
                     for service, port in [('scalengi-core', 80), ('scalengi-database', 5432), ('scalengi-identity', 8788)])
    out = kubectl('run', 'outsider', '--rm', '-i', '--quiet', '--restart=Never', f'--image={image}',
                  '--command', '--', 'bash', '-c', f'sleep 5; {probe}').stdout.split()
    assert out == ['open', 'closed', 'closed'], ('core, database, identity', out)


def remove(name):
    run(HELM, 'uninstall', 'scalengi', '--namespace', name, '--wait')
    kubectl('delete', 'namespace', name, '--timeout=600s')


def standard(source, target, keep):
    name = 'scalengi'
    print(f'Installing {source}', flush=True)
    namespace(name)
    helm('install', name, '--set', f'image.tag={source}')
    if keep:
        return
    client, password = first_sign_in(name)
    status, org = client.call('/api/v1/organizations', 'POST',
                              {'name': 'Cluster test', 'demo': True, 'locale': 'en'})
    assert status == 200, ('organization', status)
    client.organization = org['id']
    before, kept = upgrade.snapshot(client), secret(name)
    assert before['processes'], 'The demonstration data brought no diagram'
    check_redirect()
    check_isolation(name)

    def same(step):
        until('the address', answers)
        again = upgrade.sign_in(password)
        again.organization = org['id']
        assert upgrade.snapshot(again) == before, f'Data changed: {step}'
        assert secret(name) == kept, f'Secrets changed: {step}'

    print(f'Upgrading to {target}', flush=True)
    database = field(name, 'pod/scalengi-database-0', '{.metadata.uid}')
    helm('upgrade', name, '--reset-then-reuse-values', '--set', f'image.tag={target}')
    image = field(name, 'deployment/scalengi-core', '{.spec.template.spec.containers[0].image}')
    assert image.endswith(f':{target}'), image
    assert field(name, 'pod/scalengi-database-0', '{.metadata.uid}') == database, 'The upgrade restarted the database'
    same('upgrade')
    check_client_address(password)
    print('Uninstalling, then installing again', flush=True)
    run(HELM, 'uninstall', 'scalengi', '--namespace', name, '--wait')
    helm('install', name, '--set', f'image.tag={target}')
    same('reinstallation')
    print('Refusing new passwords for existing data', flush=True)
    run(HELM, 'uninstall', 'scalengi', '--namespace', name, '--wait')
    kubectl('-n', name, 'delete', 'secret', 'scalengi')
    refused = run(HELM, 'install', 'scalengi', str(CHART), '--namespace', name, '--set', f'url={URL}', check=False)
    assert refused.returncode and 'restore the Secret' in refused.stderr, refused.stderr
    kubectl('delete', 'namespace', name, '--timeout=600s')


def external_database(target):
    print('Installing with an external PostgreSQL server', flush=True)
    image = re.search(r'^  image: (postgres:\S+)$', (CHART / 'values.yaml').read_text(), re.M).group(1)
    words = {role: secrets.token_hex(24) for role in
             ('SCALENGI_DB_PASSWORD', 'SCALENGI_APP_PASSWORD', 'SCALENGI_IDENTITY_DB_PASSWORD',
              'SCALENGI_IDENTITY_APP_PASSWORD', 'POSTGRES_PASSWORD')}
    kubectl('create', 'namespace', 'elsewhere')
    kubectl('-n', 'elsewhere', 'run', 'server', f'--image={image}', '--port=5432', '--expose',
            *(f'--env={key}={value}' for key, value in words.items()))
    kubectl('-n', 'elsewhere', 'wait', '--for=condition=Ready', 'pod/server', '--timeout=600s')
    until('the external server', lambda: kubectl('-n', 'elsewhere', 'exec', 'server', '--', 'pg_isready', '-h',
                                                 '127.0.0.1', check=False).returncode == 0)
    kubectl('-n', 'elsewhere', 'exec', '-i', 'server', '--', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1',
            stdin=(ROOT / 'deploy/init-databases.sql').read_text())
    name = 'scalengi-external'
    namespace(name)
    host = 'server.elsewhere:5432'
    values = {
        'core-database-url': f'postgresql://scalengi_app:{words["SCALENGI_APP_PASSWORD"]}@{host}/scalengi',
        'core-migration-url': f'postgresql://scalengi_migrator:{words["SCALENGI_DB_PASSWORD"]}@{host}/scalengi',
        'identity-database-url': f'postgresql://identity_app:{words["SCALENGI_IDENTITY_APP_PASSWORD"]}@{host}/scalengi_identity',
        'identity-migration-url': f'postgresql://identity_migrator:{words["SCALENGI_IDENTITY_DB_PASSWORD"]}@{host}/scalengi_identity',
        'connector-key': secrets.token_hex(32),
        'encryption-key': secrets.token_hex(32),
    }
    kubectl('apply', '-f', '-', stdin=json.dumps({
        'apiVersion': 'v1', 'kind': 'Secret', 'metadata': {'name': 'my-secret', 'namespace': name},
        'data': {key: base64.b64encode(value.encode()).decode() for key, value in values.items()}}))
    helm('install', name, '--set', f'image.tag={target}', '--set', 'postgresql.enabled=false',
         '--set', 'existingSecret=my-secret')
    first_sign_in(name)
    assert not field(name, 'statefulsets,pvc', '{.items[*].metadata.name}'), 'A database was deployed'
    remove(name)


def diagnose():
    for args in (['get', 'pods', '-A', '-o', 'wide'], ['get', 'events', '-A', '--sort-by=.lastTimestamp']):
        print('\n'.join(kubectl(*args, check=False).stdout.splitlines()[-40:]))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--tag', default=(ROOT / 'VERSION').read_text().strip())
    parser.add_argument('--from-tag', help='Older release to upgrade from (default: --tag)')
    parser.add_argument('--load', action='append', default=[], help='Local image to copy into the cluster')
    parser.add_argument('--keep', action='store_true', help='Install --tag only, and leave the cluster running')
    args = parser.parse_args()
    if not HELM:
        raise SystemExit('Helm is missing: bash scripts/install-helm.sh')
    if args.keep:
        # A browser remembers the strict HTTPS policy of an address: spare plain localhost.
        global URL
        URL = f'https://scalengi.localhost:{PORT}'
    done = False
    try:
        start_cluster(args.load)
        standard(args.tag if args.keep else args.from_tag or args.tag, args.tag, args.keep)
        if not args.keep:
            external_database(args.tag)
        done = True
    finally:
        if not done:
            diagnose()
        if not (done and args.keep):
            run('docker', 'rm', '-f', '-v', NODE, check=False)
            shutil.rmtree(WORK)
    if args.keep:
        print(f'{URL} (KUBECONFIG={WORK / "kubeconfig"}). Remove with: docker rm -f -v {NODE}')
        print(kubectl('-n', 'scalengi', 'logs', 'deployment/scalengi-identity').stdout)
    else:
        print('Helm chart passed: installation, HTTPS, upgrade, reinstallation, external database.')


if __name__ == '__main__':
    main()
