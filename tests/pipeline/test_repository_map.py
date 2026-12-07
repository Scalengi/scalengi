import copy
import importlib.util
from pathlib import Path
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('repo_navigation', SOURCE / 'scripts/repo.py')
repo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repo)


class RepositoryMap(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / 'contract.md').write_text('Contract')
        self.data = {'schemaVersion': 1, 'entries': [{'id': 'identity', 'status': 'planned', 'purpose': 'Identité et sessions', 'keywords': ['connexion'], 'paths': ['contract.md'], 'dependsOn': []}]}

    def tearDown(self):
        self.tmp.cleanup()

    def test_real_map(self):
        self.assertEqual(repo.validate(repo.load()), [])

    def test_broken_contract_link(self):
        (self.root / 'contract.md').write_text('[test](missing.md)')
        self.assertTrue(repo.validate(self.data, self.root))

    def test_missing_path(self):
        self.data['entries'][0]['paths'] = ['absent.md']
        self.assertTrue(repo.validate(self.data, self.root))

    def test_secret_path(self):
        (self.root / '.env').write_text('not a secret fixture')
        self.data['entries'][0]['paths'] = ['.env']
        self.assertTrue(repo.validate(self.data, self.root))

    def test_parent_escape(self):
        self.data['entries'][0]['paths'] = ['../contract.md']
        self.assertTrue(repo.validate(self.data, self.root))

    def test_symlink_escape(self):
        (self.root / 'escape').symlink_to(self.root.parent, target_is_directory=True)
        self.data['entries'][0]['paths'] = ['escape']
        self.assertTrue(repo.validate(self.data, self.root))

    def test_unknown_dependency(self):
        self.data['entries'][0]['dependsOn'] = ['unknown']
        self.assertTrue(repo.validate(self.data, self.root))

    def test_cycle(self):
        second = copy.deepcopy(self.data['entries'][0])
        second['id'] = 'authorization'
        second['dependsOn'] = ['identity']
        self.data['entries'][0]['dependsOn'] = ['authorization']
        self.data['entries'].append(second)
        self.assertTrue(repo.validate(self.data, self.root))

    def test_accent_search(self):
        self.assertEqual(repo.search(self.data['entries'], 'identite')[0]['id'], 'identity')

    def test_unknown_status(self):
        self.data['entries'][0]['status'] = 'implemented-maybe'
        self.assertTrue(repo.validate(self.data, self.root))
