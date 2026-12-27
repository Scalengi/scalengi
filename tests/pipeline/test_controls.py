import datetime as dt
import importlib.util
import json
import re
from pathlib import Path
import shutil
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('control', SOURCE / 'scripts/control.py')
control = importlib.util.module_from_spec(spec)
spec.loader.exec_module(control)


class Gates(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for name in ['.github', 'config', 'docs']:
            shutil.copytree(SOURCE / name, self.root / name)
        for name in ['VERSION', 'pnpm-workspace.yaml']:
            shutil.copy(SOURCE / name, self.root / name)
        (self.root / 'config/components.json').write_text(json.dumps({'schemaVersion': 1, 'components': []}))
        for name in ['architecture.md', 'matrice-fonctionnalites.md', 'SECURITY.md']:
            if (SOURCE / name).is_file():
                shutil.copy(SOURCE / name, self.root / name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_foundation_passes(self):
        self.assertEqual(control.validate(self.root), [])

    def test_empty_release_rejected(self):
        self.assertTrue(control.validate(self.root, release=True))

    def test_public_release_requires_license_and_contributor_agreement(self):
        errors = control.validate(self.root, release=True)
        self.assertTrue(any('LICENSE' in error for error in errors))
        self.assertTrue(any('CLA.md' in error for error in errors))
        (self.root / 'LICENSE').write_text('License fixture')
        (self.root / 'CLA.md').write_text('Contributor agreement fixture')
        errors = control.validate(self.root, release=True)
        self.assertFalse(any('LICENSE' in error or 'CLA.md' in error for error in errors))

    def test_floating_action_rejected(self):
        path = self.root / '.github/workflows/ci.yml'
        path.write_text(re.sub(r'actions/checkout@[0-9a-f]{40}', 'actions/checkout@main', path.read_text()))
        self.assertTrue(control.validate(self.root))

    def test_unregistered_app_rejected(self):
        path = self.root / 'apps/new/package.json'
        path.parent.mkdir(parents=True)
        path.write_text('{}')
        self.assertTrue(control.validate(self.root))

    ACCEPTED = {'id': 'CVE-2026-0001', 'package': 'pkg:deb/debian/libc6@2.41-1', 'release': '1.4.0',
                'reason': 'test', 'owner': 'test', 'scope': 'exact', 'reviewOn': '2026-11-06'}

    def exception_errors(self, version='1.4.0', releasing=True, **changes):
        (self.root / 'config/security-exceptions.json').write_text(
            json.dumps({'exceptions': [{**self.ACCEPTED, **changes}]}))
        (self.root / 'VERSION').write_text(version + '\n')
        errors = control.validate(self.root, release=releasing, today=dt.date(2026, 10, 6))
        return [error for error in errors if 'xception' in error or 'réexamen' in error]

    def test_an_exception_is_accepted_for_its_release_only(self):
        self.assertEqual(self.exception_errors(), [])
        self.assertTrue(self.exception_errors(version='1.4.1'))
        # Between two releases, a kept exception does not stop the work.
        self.assertEqual(self.exception_errors(version='1.4.1', releasing=False), [])

    def test_expired_exception_rejected(self):
        for releasing in (True, False):
            self.assertTrue(self.exception_errors(releasing=releasing, reviewOn='2026-10-06'))
            self.assertTrue(self.exception_errors(releasing=releasing, reviewOn='2027-10-06'))

    def test_a_wide_or_incomplete_exception_is_rejected(self):
        for change in [{'package': 'pkg:deb/debian/libc6'}, {'package': 'libc6'}, {'id': 'CVE-2026-*'},
                       {'release': '1.4'}, {'reason': ''}, {'package': ''}]:
            self.assertTrue(self.exception_errors(releasing=False, **change), change)

    def test_the_scanner_ignores_the_accepted_flaw_of_this_release_only(self):
        self.exception_errors()
        self.assertEqual(control.accepted_flaws(self.root, '1.4.0'), {'vulnerabilities': [
            {'id': 'CVE-2026-0001', 'purls': ['pkg:deb/debian/libc6@2.41-1'], 'expired_at': '2026-11-06T00:00:00Z',
             'statement': 'test'}]})
        self.assertEqual(control.accepted_flaws(self.root, '1.4.1'), {'vulnerabilities': []})

    def test_privileged_pr_rejected(self):
        path = self.root / '.github/workflows/ci.yml'
        path.write_text(path.read_text().replace('pull_request:', 'pull_request_target:'))
        self.assertTrue(control.validate(self.root))

    def test_a_shorter_wait_for_new_packages_is_rejected(self):
        path = self.root / 'pnpm-workspace.yaml'
        settings = path.read_text()
        for value in ['minimumReleaseAge: 60', '']:
            path.write_text(re.sub(r'^minimumReleaseAge: \d+$', value, settings, flags=re.M))
            self.assertTrue(any('minimumReleaseAge' in error for error in control.validate(self.root)))

    def test_a_release_needs_an_approval_nobody_can_skip(self):
        reviewed = {'can_admins_bypass': False,
                    'protection_rules': [{'type': 'required_reviewers', 'reviewers': [{'type': 'User'}]}]}
        self.assertEqual(control.approval_errors(reviewed), [])
        self.assertTrue(control.approval_errors({**reviewed, 'can_admins_bypass': True}))
        self.assertTrue(control.approval_errors({**reviewed, 'protection_rules': [{'type': 'branch_policy'}]}))
        self.assertTrue(control.approval_errors({}))
