"""An untested change is measured, reported, and refused once the check blocks."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('coverage_check', SOURCE / 'scripts/coverage.py')
coverage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(coverage)

CORE = 'services/core-api/rust/a.rs'
IDENTITY = 'services/identity-api/rust/b.rs'
WEB = 'apps/web/src/c.tsx'
RUST = 'fn one() {}\nfn two() {}\n\n#[cfg(test)]\nmod tests {\n    fn check() {}\n}\n'


class Coverage(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.git('init', '-q')
        for name in (CORE, IDENTITY):
            self.write(name, RUST)
        self.write(WEB, 'one\ntwo\n')
        self.settings()
        self.git('add', '-A')
        self.git('commit', '-q', '-m', 'base')
        self.report('core/core.lcov', self.root / CORE, {1: 1, 2: 1, 6: 0})
        self.report('identity.lcov', self.root / IDENTITY, {1: 1, 2: 1})
        self.report('web/lcov.info', 'src/c.tsx', {1: 1, 2: 1})

    def git(self, *args):
        # From a Git hook, these variables would point at the real repository.
        env = {name: value for name, value in os.environ.items() if not name.startswith('GIT_')}
        subprocess.run(['git', '-C', str(self.root), '-c', 'user.name=a', '-c', 'user.email=a@example.org',
                        '-c', 'core.hooksPath=/dev/null', *args], check=True, capture_output=True, env=env)

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def settings(self, floor=50, blocking=True):
        self.write(coverage.CONFIG, json.dumps({'floors': dict.fromkeys(coverage.COMPONENTS, floor),
                                                'changedLines': {'minimum': 80, 'blocking': blocking}}))

    def report(self, name, source, lines):
        hits = ''.join(f'DA:{number},{count}\n' for number, count in lines.items())
        self.write(coverage.REPORTS / name, f'SF:{source}\n{hits}end_of_record\n')

    def check(self):
        return coverage.check(self.root, 'HEAD')

    def test_nothing_changed(self):
        report, errors, warnings, missing = self.check()
        self.assertEqual((errors, warnings, missing), ([], [], {}))
        self.assertIn('No changed line to test', report)

    def test_an_untested_change_is_refused(self):
        self.write(WEB, 'one\ntwo\nthree\nfour\n')
        self.report('web/lcov.info', 'src/c.tsx', {1: 1, 2: 1, 3: 0, 4: 0})
        report, errors, _, missing = self.check()
        self.assertEqual(missing, {WEB: [(3, 4)]})
        self.assertIn(f'`{WEB}`: 3–4', report)
        self.assertEqual(len(errors), 1)
        self.assertIn('0.0 % of the changed lines are tested', errors[0])

    def test_it_only_warns_until_it_blocks(self):
        self.write(WEB, 'one\nTWO\n')
        self.report('web/lcov.info', 'src/c.tsx', {1: 1, 2: 0})
        self.settings(blocking=False)
        _, errors, warnings, _ = self.check()
        self.assertEqual((errors, len(warnings)), ([], 1))

    def test_a_tested_change_passes(self):
        self.write(WEB, 'one\ntwo\nthree\nfour\n')
        self.report('web/lcov.info', 'src/c.tsx', {1: 1, 2: 1, 3: 1, 4: 1})
        report, errors, warnings, _ = self.check()
        self.assertEqual((errors, warnings), ([], []))
        self.assertIn('100.0 % tested** (2 of 2', report)

    def test_lines_run_by_a_browser_count(self):
        self.write(WEB, 'one\nTWO\n')
        self.report('web/lcov.info', 'src/c.tsx', {1: 1, 2: 0})
        # Line 9 is not executable for the unit report: it is left out.
        self.report('browser/a-1.lcov', WEB, {2: 1, 9: 1})
        report, errors, _, _ = self.check()
        self.assertEqual(errors, [])
        self.assertIn('| web | 100.0 % (2 of 2) |', report)

    def test_the_lines_of_a_rust_test_do_not_count(self):
        self.write(CORE, RUST.replace('fn check() {}', 'fn check() { panic!() }'))
        report, errors, _, _ = self.check()
        self.assertEqual(errors, [])
        self.assertIn('No changed line to test', report)
        self.assertIn('| core-api | 100.0 % (2 of 2) |', report)

    def test_a_component_below_its_floor_is_refused(self):
        self.report('identity.lcov', self.root / IDENTITY, {1: 0, 2: 0})
        self.assertIn('identity-api: 0.00 % of the lines are tested, below the floor of 50 %', self.check()[1])

    def test_a_missing_report_is_refused(self):
        (self.root / coverage.REPORTS / 'identity.lcov').unlink()
        self.assertEqual(self.check()[1], ['identity-api: no coverage report'])

    def test_the_real_settings_cover_every_component(self):
        settings = json.loads((SOURCE / coverage.CONFIG).read_text())
        self.assertEqual(set(settings['floors']), set(coverage.COMPONENTS))


if __name__ == '__main__':
    unittest.main()
