import re
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ComposeInstall(unittest.TestCase):
    """`docker compose up` at the root: one machine, generated secrets, operator guarantees."""

    def setUp(self):
        self.compose = (ROOT / 'compose.yml').read_text()
        self.generator = (ROOT / 'deploy/local/generate-secrets.sh').read_text()

    def test_the_core_port_and_the_https_proxy_are_the_only_ones_published(self):
        self.assertEqual(self.compose.count('    ports:\n'), 2)
        # Open to the network by default; behind the HTTPS proxy, on loopback only.
        self.assertIn('      - "${SCALENGI_LISTEN:-${SCALENGI_DOMAIN:+127.0.0.1}}:${SCALENGI_PORT:-8080}:4000"\n', self.compose)
        self.assertIn('      - "80:80"\n      - "443:443"\n', self.compose)

    def test_one_address_for_the_core_and_the_identity_service(self):
        url = '${SCALENGI_DOMAIN:+https://}${SCALENGI_DOMAIN:-${SCALENGI_URL:-http://localhost:${SCALENGI_PORT:-8080}}}'
        self.assertIn(f'      PUBLIC_ORIGIN: {url}\n', self.compose)
        self.assertIn(f'      SCALENGI_AUTH_ALLOWED_ORIGINS: {url}\n', self.compose)
        self.assertIn('SCALENGI_ANY_ADDRESS: "true"', self.compose)

    def test_https_is_one_setting(self):
        proxy = self.compose[self.compose.index('\n  https:\n'):self.compose.index('\nnetworks:\n')]
        self.assertIn('replicas: 0${SCALENGI_DOMAIN:+1}', proxy)
        self.assertRegex(proxy, r'image: caddy:[\d.]+-alpine@sha256:[0-9a-f]{64}')
        self.assertIn('<<: *hardening', proxy)
        self.assertIn('networks: [default]', proxy, 'never on the database network')
        # Production mode and Secure cookies follow the HTTPS address.
        self.assertIn('NODE_ENV: auto', self.compose)
        self.assertIn('SCALENGI_AUTH_COOKIE_SECURE: auto', self.compose)
        self.assertIn('TRUSTED_PROXY_IPS: ${SCALENGI_DOMAIN:+https}', self.compose)

    def test_production_keeps_its_exact_https_origin(self):
        production = (ROOT / 'deploy/compose.production.yml').read_text()
        for name in ['SCALENGI_URL', 'SCALENGI_LISTEN', 'SCALENGI_ANY_ADDRESS', 'SCALENGI_DOMAIN']:
            self.assertNotIn(name, production)
        self.assertIn('- 127.0.0.1:${SCALENGI_PORT:-8080}:4000', production)
        self.assertIn('NODE_ENV: production', production)

    def test_no_secret_lives_in_the_file(self):
        self.assertNotRegex(self.compose, r'PASSWORD:\s*[^/\s]')
        for name in ['DATABASE_URL_FILE', 'MIGRATION_DATABASE_URL_FILE', 'SCALENGI_CONNECTOR_KEY_FILE',
                     'SCALENGI_AUTH_DATABASE_URL_FILE', 'SCALENGI_IDENTITY_MIGRATION_DATABASE_URL_FILE']:
            self.assertIn(name, self.compose)

    def test_secrets_are_generated_once_and_owner_only(self):
        self.assertIn('[ -f "$root/.generated" ] && exit 0', self.generator)
        self.assertIn('chmod 0400', self.generator)
        self.assertIn('/dev/urandom', self.generator)

    def test_standard_profile_and_migrator_roles(self):
        self.assertIn('SCALENGI_INSTALLATION_PROFILE: standard', self.compose)
        self.assertNotIn('DEMO_ADMIN', self.compose)
        self.assertIn('command: [scalengi-core-api, migrate]', self.compose)
        self.assertIn('command: [scalengi-identity-api, migrate]', self.compose)

    def test_the_file_stands_alone(self):
        """Downloaded alone, compose.yml mounts nothing from a clone: its scripts are inline."""
        self.assertNotRegex(self.compose, r'^\s+- \./', 'no bind mount from the repository')
        configs = self.compose[self.compose.index('\nconfigs:\n'):]
        for name, source in [('generate-secrets', 'deploy/local/generate-secrets.sh'),
                             ('init-databases', 'deploy/init-databases.sql')]:
            block = re.search(rf'^  {name}:\n    content: \|\n((?:      .*\n|\n)+)', configs, re.MULTILINE)
            self.assertIsNotNone(block, name)
            inline = '\n'.join(line[6:] for line in block.group(1).splitlines()).strip()
            expected = (ROOT / source).read_text().replace('$', '$$').strip()
            self.assertEqual(inline, expected, f'{name} differs from {source}')

    def test_restart_keeps_the_core_reachable(self):
        """No shared network namespace: `docker compose restart` would cut the Core off."""
        for path in ['compose.yml', 'deploy/compose.production.yml']:
            text = (ROOT / path).read_text()
            self.assertNotIn('network_mode: service:', text, path)
            self.assertIn('IDENTITY_URL: http://identity:8788', text, path)
        self.assertIn('SCALENGI_AUTH_PRIVATE_NETWORK: "true"', self.compose)
        self.assertRegex(self.compose, r'  database:\n    internal: true')

    def test_one_database_server_two_isolated_databases(self):
        self.assertNotIn('identity-database', self.compose)
        init = (ROOT / 'deploy/init-databases.sql').read_text()
        self.assertIn('CREATE DATABASE scalengi OWNER scalengi_migrator', init)
        self.assertIn('CREATE DATABASE scalengi_identity OWNER identity_migrator', init)
        self.assertIn('REVOKE ALL ON DATABASE scalengi, scalengi_identity', init)
        self.assertEqual(init.count('CREATE ROLE'), init.count('NOSUPERUSER'))
        # Each service reads only its own secret files.
        for user in ['10001', '10002', '10003', '10004']:
            self.assertIn(user, self.generator)

    def test_the_first_start_creates_the_administrator(self):
        self.assertIn('SCALENGI_INITIAL_ADMIN_EMAIL: ${SCALENGI_ADMIN_EMAIL:-admin@scalengi.localhost}', self.compose)

    def test_the_readme_gives_the_one_command(self):
        # public/README.md becomes the README of the published tree.
        readme = next(path for path in (ROOT / 'public/README.md', ROOT / 'README.md')
                      if path.exists()).read_text()
        self.assertIn('releases/latest/download/compose.yml', readme)
        self.assertIn('docker compose pull && docker compose up -d', readme)
        self.assertIn('docker compose logs identity', readme)
        self.assertIn('http://<server address>:8080', readme)
        self.assertIn('SCALENGI_LISTEN=127.0.0.1', readme)
        self.assertIn('SCALENGI_DOMAIN=scalengi.example.org', readme)
        self.assertIn('docker compose exec identity scalengi-identity-api create-admin --email', readme)

    def test_the_release_pins_its_own_images(self):
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        from release import pinned_compose
        pinned = pinned_compose(self.compose, '2.3.4')
        self.assertEqual(set(re.findall(r'SCALENGI_VERSION:-([^}]+)', pinned)), {'2.3.4'})


class Codespace(unittest.TestCase):
    """The README's Codespaces button: the root compose.yml plus a demo override."""

    def setUp(self):
        self.folder = ROOT / '.devcontainer'

    def test_the_container_runs_the_setup_scripts(self):
        import json
        config = json.loads((self.folder / 'devcontainer.json').read_text())
        self.assertIn('ghcr.io/devcontainers/features/docker-in-docker:2', config['features'])
        self.assertEqual(config['forwardPorts'], [8080])
        for command in ['postCreateCommand', 'postStartCommand']:
            script = config[command].split()[-1]
            self.assertTrue((ROOT / script).is_file(), script)
        for name in config['customizations']['codespaces']['openFiles']:
            self.assertTrue((ROOT / name).is_file(), name)

    def test_the_override_only_changes_the_address_and_the_profile(self):
        override = (self.folder / 'compose.codespaces.yml').read_text()
        self.assertEqual(re.findall(r'^  (\w+):$', override, re.MULTILINE), ['core', 'identity'])
        self.assertIn('PUBLIC_ORIGIN: ${SCALENGI_PUBLIC_ORIGIN:?', override)
        self.assertIn('SCALENGI_AUTH_ALLOWED_ORIGINS: ${SCALENGI_PUBLIC_ORIGIN:?', override)
        self.assertIn('SCALENGI_INSTALLATION_PROFILE: demo', override)
        self.assertIn('SCALENGI_INITIAL_ADMIN_EMAIL: !reset null', override)
        self.assertNotRegex(override, r'_PASSWORD:\s+(?!\$\{)', 'the password comes from the .env written by setup-demo.sh')

    def test_the_demo_password_is_the_one_on_the_welcome_page(self):
        setup = (self.folder / 'setup-demo.sh').read_text()
        default = re.search(r'password="\$\{password:-([^}]+)\}"', setup).group(1)
        self.assertIn(f'`{default}`', (self.folder / 'WELCOME.md').read_text())
        # The identity service refuses a weaker demo password at the first start.
        self.assertTrue(12 <= len(default) <= 128)
        self.assertRegex(default, r'[A-Z]')
        self.assertRegex(default, r'[a-z]')
        self.assertRegex(default, r'[0-9]')
        self.assertRegex(default, r'[^A-Za-z0-9]')
        self.assertNotIn('admin', default.lower())
        # SCALENGI_DEMO_PASSWORD (environment or Codespaces secret) still wins.
        self.assertIn('password="${SCALENGI_DEMO_PASSWORD:-', setup)

    def test_the_settings_are_never_committed(self):
        setup = (self.folder / 'setup-demo.sh').read_text()
        self.assertIn('umask 077', setup)
        ignored = (ROOT / '.gitignore').read_text().splitlines()
        self.assertIn('.env', ignored)

    def test_the_readme_has_the_button(self):
        # public/README.md becomes the README of the published tree.
        readme = next(path for path in (ROOT / 'public/README.md', ROOT / 'README.md')
                      if path.exists()).read_text()
        self.assertIn('https://codespaces.new/Scalengi/scalengi?quickstart=1', readme)

if __name__ == '__main__':
    unittest.main()
