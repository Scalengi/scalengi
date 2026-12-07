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

    def test_expired_exception_rejected(self):
        path = self.root / 'config/security-exceptions.json'
        path.write_text(json.dumps({'exceptions': [{'id': 'CVE-test', 'reason': 'test', 'owner': 'test', 'scope': 'exact', 'reviewOn': '2020-01-01'}]}))
        self.assertTrue(control.validate(self.root, today=dt.date(2026,10,6)))

    def test_privileged_pr_rejected(self):
        path = self.root / '.github/workflows/ci.yml'
        path.write_text(path.read_text().replace('pull_request:', 'pull_request_target:'))
        self.assertTrue(control.validate(self.root))
