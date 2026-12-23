"""The Helm chart, rendered: what an operator sets, and the guarantees every pod keeps.

scripts/test-helm.py installs it on a real cluster."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CHART = ROOT / 'deploy/helm/scalengi'
HELM = shutil.which('helm', path=f'{ROOT / ".tools"}{os.pathsep}{os.environ["PATH"]}')
URL = 'url=https://scalengi.example.org'


class Files(unittest.TestCase):
    def test_the_databases_are_created_as_with_compose(self):
        self.assertEqual((CHART / 'files/init-databases.sql').read_text(),
                         (ROOT / 'deploy/init-databases.sql').read_text())

    def test_the_guide_and_the_readme_give_the_release_asset(self):
        asset = 'releases/latest/download/scalengi-chart.tgz'
        for name in ['README.md', 'docs/operations/kubernetes.md']:
            self.assertIn(asset, (ROOT / name).read_text(), name)
        self.assertIn("'scalengi-chart.tgz'", (ROOT / 'scripts/release.py').read_text())


# A machine without Helm skips these; CI installs it and must run them.
@unittest.skipUnless(HELM or os.environ.get('CI'), 'Helm is missing: bash scripts/install-helm.sh')
class Rendered(unittest.TestCase):
    def helm(self, *settings, name='scalengi', extra=()):
        command = [HELM, 'template', name, str(CHART), '--namespace', 'here', *extra]
        for setting in settings:
            command += ['--set', setting]
        return subprocess.run(command, text=True, capture_output=True, timeout=60)

    def render(self, *settings, **options):
        result = self.helm(*settings, **options)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def refused(self, message, *settings, **options):
        result = self.helm(*settings, **options)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)

    @staticmethod
    def container(text, name):
        """One container of the rendered pods, up to the next one."""
        start = text.index(f'- name: {name}\n          image:')
        return re.split(r'\n        - name: |\n      containers:|\n      volumes:', text[start:], maxsplit=1)[0]

    def test_the_address_is_required_and_exact(self):
        self.refused('Set url to the exact address')
        self.refused('/url', 'url=https://scalengi.example.org/')
        self.refused('/url', 'url=scalengi.example.org')

    def test_a_mistyped_setting_is_refused(self):
        self.refused('postgres', URL, 'postgres.enabled=false')

    def test_every_container_is_restricted(self):
        text = self.render(URL)
        containers = text.count('          image: ')
        self.assertEqual(containers, 7)
        for guarantee in ['readOnlyRootFilesystem: true', 'runAsNonRoot: true', 'drop: [ALL]',
                          'allowPrivilegeEscalation: false', 'type: RuntimeDefault']:
            self.assertGreaterEqual(text.count(guarantee), containers, guarantee)
        self.assertEqual(text.count('automountServiceAccountToken: false'), 3)

    def test_each_container_reads_only_its_own_keys(self):
        text = self.render(URL)
        for name, keys in {
            'core-migrate': {'core-migrator-password'},
            'core': {'core-password', 'connector-key'},
            'identity-migrate': {'identity-migrator-password'},
            'identity': {'identity-password', 'encryption-key'},
            'wait-for-database': set(),
        }.items():
            self.assertEqual(set(re.findall(r'  key: ([\w-]+)', self.container(text, name))), keys, name)

    def test_one_process_and_no_overlap_during_an_upgrade(self):
        text = self.render(URL)
        self.assertEqual(text.count('replicas: 1'), 3)
        self.assertEqual(text.count('type: Recreate'), 2)

    def test_the_images_are_those_of_the_chart_unless_a_tag_is_set(self):
        version = (ROOT / 'VERSION').read_text().strip()
        self.assertEqual(self.render(URL).count(f'-api:{version}\n'), 4)
        self.assertEqual(self.render(URL, 'image.tag=9.9.9').count('-api:9.9.9\n'), 4)

    def test_an_external_server_replaces_the_included_one(self):
        self.refused('set existingSecret', URL, 'postgresql.enabled=false')
        text = self.render(URL, 'postgresql.enabled=false', 'existingSecret=mine')
        for absent in ['StatefulSet', 'kind: Secret', 'wait-for-database', 'DATABASE_PASSWORD']:
            self.assertNotIn(absent, text)
        self.assertEqual(set(re.findall(r'  key: ([\w-]+)', text)),
                         {'core-database-url', 'core-migration-url', 'identity-database-url',
                          'identity-migration-url', 'connector-key', 'encryption-key'})

    def test_no_new_password_on_an_upgrade(self):
        self.refused('restore the Secret', URL, extra=['--is-upgrade'])

    def test_a_variable_of_the_operator_replaces_the_one_of_the_chart(self):
        text = self.render(URL, 'core.env.RUST_LOG=info', 'identity.env.RUST_LOG=debug', 'core.env.EXTRA=1')
        for name, level in {'core': 'info', 'identity': 'debug'}.items():
            values = re.findall(r'- name: RUST_LOG\n\s+value: "(\w+)"', self.container(text, name))
            self.assertEqual(values, [level], name)
        self.assertRegex(self.container(text, 'core'), r'- name: EXTRA\n\s+value: "1"')

    def test_a_large_number_of_a_values_file_stays_whole(self):
        with tempfile.NamedTemporaryFile('w', suffix='.yaml') as values:
            values.write('storageQuotaMb: 2000000\ncore: {env: {LIMIT: 3000000}}\n')
            values.flush()
            text = self.render(URL, extra=['--values', values.name])
        self.assertIn('value: "2000000"', text)
        self.assertIn('value: "3000000"', text)

    def test_every_interface_language_can_be_the_default(self):
        source = (ROOT / 'packages/contracts/src/workspace.ts').read_text()
        languages = re.findall(r'"(\w+)"', re.search(r'supportedLocales = \[(.*?)\]', source).group(1))
        self.assertIn('de', languages)
        for language in languages:
            self.assertIn(f'value: "{language}"', self.render(URL, f'defaultLanguage={language}'))

    def test_the_database_never_runs_as_root(self):
        self.assertIn('runAsUser: 999', self.render(URL))
        for user in ('null', '0'):
            self.refused('runAsUser', URL, f'postgresql.runAsUser={user}')

    def test_the_core_trusts_the_pods_of_the_ingress_controller(self):
        text = self.render(URL)
        name = re.search(r'name: TRUSTED_PROXY_IPS\n\s+value: "([\w-]+)\.kube-system\.svc"', text).group(1)
        self.assertRegex(text, rf'name: {name}\n  namespace: kube-system')
        text = self.render(URL, 'ingress.controller.trust=false', 'trustedProxies=192.0.2.7')
        self.assertNotIn('kube-system', text)
        self.assertRegex(text, r'name: TRUSTED_PROXY_IPS\n\s+value: "192.0.2.7"')

    def test_an_address_without_a_name_answers_for_every_host(self):
        self.assertIn('host: "scalengi.example.org"', self.render(URL))
        self.assertNotIn('host: "', self.render('url=https://192.0.2.10:8443'))

    def test_a_port_is_kept_by_the_redirection(self):
        traefik = ['--api-versions', 'traefik.io/v1alpha1/Middleware']
        self.assertNotIn('redirectScheme', self.render(URL))
        self.assertIn('redirectScheme', self.render(URL, extra=traefik))
        self.assertIn('port: "8443"', self.render('url=https://a.example.org:8443', extra=traefik))
        self.assertNotIn('redirectScheme', self.render('url=http://a.example.org', extra=traefik))


if __name__ == '__main__':
    unittest.main()
