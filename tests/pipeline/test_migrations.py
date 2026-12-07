import importlib.util
from pathlib import Path
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('migration_checks', ROOT / 'scripts/check-migrations.py')
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)

class MigrationIntegrity(unittest.TestCase):
    def test_changed_sql_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shutil.copytree(ROOT / 'db', root / 'db')
            shutil.copytree(ROOT / 'deploy', root / 'deploy')
            migration = next((root / 'db/migrations').glob('*.sql'))
            migration.write_text(migration.read_text() + '\n-- drift\n')
            with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
                checks.validate(root)

    def test_forgotten_migration_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shutil.copytree(ROOT / 'db', root / 'db')
            shutil.copytree(ROOT / 'deploy', root / 'deploy')
            (root / 'db/migrations/999-forgotten.sql').write_text('BEGIN; COMMIT;')
            with self.assertRaisesRegex(ValueError, 'inventory mismatch'):
                checks.validate(root)
