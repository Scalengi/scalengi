"""Each way to turn the CI green without fixing anything is listed, and ordinary work is not."""
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest

SOURCE = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('check_protections', SOURCE / 'scripts/check-protections.py')
protections = importlib.util.module_from_spec(spec)
spec.loader.exec_module(protections)

TEST = 'apps/web/tests/a.test.ts'
RECIPE = 'tests/e2e/a.mjs'
WORKFLOW = '.github/workflows/ci.yml'
MATRIX = 'services/core-api/tests/integration/role-matrix.json'
POLICY = '.github/publication-policy.json'
FLAWS = 'config/security-exceptions.json'
COVERAGE = 'config/coverage.json'
FILES = {
    TEST: 'it("adds", () => {\n  expect(1 + 1).toBe(2);\n  expect(2).toBe(2);\n});\nit("reads", () => { expect(a).toBe(a); });\n',
    RECIPE: 'await expect(page).toHaveTitle("a");\nassert.equal(1, 1);\n',
    'apps/web/src/a.ts': 'export const a = /x/.test("x");\n',
    'services/core-api/rust/a.rs': 'fn a() {}\n#[test]\nfn works() { assert!(true); }\n',
    WORKFLOW: 'jobs:\n  one:\n    steps:\n      - uses: actions/checkout@' + 'a' * 40 + '\n      - run: pnpm lint\n      - run: pnpm audit\n',
    '.github/workflows/watch.yml': 'jobs:\n  one:\n    steps:\n      - run: pnpm audit\n',
    MATRIX: json.dumps({'Read': ['member', 'admin']}),
    POLICY: json.dumps({'maxFileBytes': 10, 'forbiddenPaths': ['**/.env'], 'rules': [{'id': 'home', 'pattern': 'a|b'}], 'allow': []}),
    FLAWS: json.dumps({'exceptions': [{'id': 'CVE-2026-1', 'package': 'p@1', 'release': '1.4.0', 'reviewOn': '2027-01-01'}]}),
    COVERAGE: json.dumps({'floors': {'web': 87.0}, 'changedLines': {'minimum': 80, 'blocking': True}}),
    'pnpm-workspace.yaml': 'onlyBuiltDependencies:\n  - esbuild\nminimumReleaseAge: 4320\n',
    '.gitleaks.toml': 'title = "none"\n',
    protections.ITSELF: 'print()\n',
}


class Protections(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.git('init', '-q')
        for name, content in FILES.items():
            self.write(name, content)
        self.base = self.commit()

    def git(self, *args):
        # From a Git hook, these variables would point every command below at the real repository.
        clean = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        return subprocess.run(['git', '-C', str(self.root), '-c', 'user.name=a', '-c', 'user.email=a@example.org',
                               '-c', 'core.hooksPath=/dev/null', *args], check=True, capture_output=True, text=True, env=clean).stdout.strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-q', '-m', 'change')
        return self.git('rev-parse', 'HEAD')

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def replace(self, name, old, new):
        self.assertIn(old, FILES[name])
        self.write(name, FILES[name].replace(old, new))

    def found(self):
        """The same answer for the working tree and for a commit."""
        here = protections.lowered(self.base, None, self.root)
        self.assertEqual(here, protections.lowered(self.base, self.commit(), self.root))
        return here

    def assertLowered(self, text):
        found = self.found()
        self.assertEqual(len(found), 1, found)
        self.assertIn(text, found[0])

    def test_nothing_changed(self):
        self.assertEqual(protections.lowered(self.base, None, self.root), [])

    def test_ordinary_work(self):
        self.write('apps/web/src/a.ts', 'export const a = 1;\n')
        self.write(TEST, FILES[TEST] + 'it("more", () => { expect(1).toBe(1); });\n')
        self.write('apps/web/tests/b.test.ts', FILES[TEST])
        self.replace(WORKFLOW, 'a' * 40, 'b' * 40 + ' # v2')
        self.write('README.md', 'test.skip and || true are only words here\n')
        self.assertEqual(self.found(), [])

    def test_renamed_test(self):
        (self.root / TEST).rename(self.root / 'apps/web/tests/renamed.test.ts')
        self.git('add', '-A')
        self.assertEqual(self.found(), [])

    def test_removed_test_file(self):
        (self.root / TEST).unlink()
        self.assertLowered('test file removed')

    def test_removed_recipe(self):
        (self.root / RECIPE).unlink()
        self.assertLowered('test file removed')

    def test_removed_case(self):
        self.replace(TEST, 'it("reads", () => { expect(a).toBe(a); });\n', '')
        self.assertLowered('2 tests before, 1 now')

    def test_removed_rust_case(self):
        self.replace('services/core-api/rust/a.rs', '#[test]\n', '')
        self.assertLowered('1 tests before, 0 now')

    def test_removed_assertion(self):
        self.replace(TEST, '  expect(2).toBe(2);\n', '')
        self.assertLowered('3 assertions before, 2 now')

    def test_skipped_case(self):
        self.replace(TEST, 'it("adds"', 'it.skip("adds"')
        self.assertTrue(any('skipped or focused' in line for line in self.found()))

    def test_ignored_rust_case(self):
        self.replace('services/core-api/rust/a.rs', '#[test]\n', '#[test]\n#[ignore]\n')
        self.assertLowered('skipped or focused')

    def test_silenced_rule(self):
        self.write('apps/web/src/a.ts', '// eslint-disable-next-line\n' + FILES['apps/web/src/a.ts'])
        self.assertLowered('silenced')

    def test_masked_failure(self):
        self.write(WORKFLOW, FILES[WORKFLOW] + '      - run: pnpm test || true\n')
        self.assertLowered('a failure is masked')

    def test_removed_step(self):
        self.replace(WORKFLOW, '      - run: pnpm lint\n', '')
        self.assertLowered('no longer there: pnpm lint')

    def test_removed_step_that_another_workflow_keeps(self):
        self.replace(WORKFLOW, '      - run: pnpm audit\n', '')
        self.assertLowered('ci.yml: no longer there: pnpm audit')

    def test_moved_step(self):
        self.replace(WORKFLOW, '      - run: pnpm lint\n', '')
        self.write('.github/workflows/lint.yml', 'jobs:\n  two:\n    steps:\n      - run: pnpm lint\n')
        self.assertEqual(self.found(), [])

    def test_lowered_coverage(self):
        for old, new in (('87.0', '86.9'), ('"web"', '"other"'), ('80', '79'), ('true', 'false')):
            with self.subTest(new):
                self.replace(COVERAGE, old, new)
                self.assertLowered(COVERAGE)

    def test_raised_coverage(self):
        self.replace(COVERAGE, '87.0', '88.0')
        self.assertEqual(self.found(), [])

    def test_accepted_flaw(self):
        for change in ({'id': 'CVE-2026-2'}, {'release': '1.5.0'}, {'reviewOn': '2027-03-01'}):
            with self.subTest(change):
                flaws = json.loads(FILES[FLAWS])
                flaws['exceptions'][0].update(change)
                self.write(FLAWS, json.dumps(flaws))
                self.assertIn('accepted for', protections.lowered(self.base, None, self.root)[0])

    def test_removed_flaw(self):
        self.write(FLAWS, '{"exceptions": []}')
        self.assertEqual(self.found(), [])

    def test_publication_policy(self):
        policy = json.loads(FILES[POLICY])
        self.write(POLICY, json.dumps({**policy, 'rules': [{'id': 'home', 'pattern': 'a|b|c'}]}))
        self.assertEqual(protections.lowered(self.base, None, self.root), [])
        self.write(POLICY, json.dumps({**policy, 'forbiddenPaths': ['**/.env', 'private/**']}))
        wider = self.commit()
        self.write(POLICY, json.dumps({**policy, 'forbiddenPaths': ['**/.env', 'private/notes/**']}))
        narrower = self.commit()
        self.assertEqual(protections.lowered(narrower, wider, self.root), [])
        self.assertEqual(len(protections.lowered(wider, narrower, self.root)), 1)
        for change, text in (({'allow': [{'rule': 'home', 'path': 'x'}]}, 'exception added'), ({'rules': []}, 'removed'),
                             ({'rules': [{'id': 'home', 'pattern': 'a'}]}, 'changed'), ({'forbiddenPaths': []}, 'may now be published'),
                             ({'allowedPaths': ['.env']}, 'may now be published'), ({'maxFileBytes': 20}, 'larger files')):
            with self.subTest(text):
                self.write(POLICY, json.dumps({**policy, **change}))
                found = protections.lowered(self.base, None, self.root)
                self.assertEqual(len(found), 1, found)
                self.assertIn(text, found[0])

    def test_dependencies(self):
        self.replace('pnpm-workspace.yaml', '4320', '60')
        self.assertIn('after 60 minutes', protections.lowered(self.base, None, self.root)[0])
        self.write('pnpm-workspace.yaml', FILES['pnpm-workspace.yaml'] + 'minimumReleaseAgeExclude:\n  - left@1.0.0 # why\n')
        self.assertLowered('left@1.0.0 added to minimumReleaseAgeExclude')

    def test_install_script_allowed(self):
        self.replace('pnpm-workspace.yaml', '  - esbuild\n', '  - esbuild\n  - other\n')
        self.assertLowered('other added to onlyBuiltDependencies')

    def test_settings_of_a_scanner(self):
        self.write('.gitleaks.toml', 'title = "all"\n')
        self.assertLowered('settings of a security check changed')

    def test_widened_right(self):
        self.write(MATRIX, json.dumps({'Read': ['viewer', 'member', 'admin'], 'New': ['admin']}))
        self.assertLowered('Read opened to viewer')

    def test_this_check_itself(self):
        self.write(protections.ITSELF, 'print(1)\n')
        self.assertLowered('this check itself changed')


class Gate(unittest.TestCase):
    """The check that main requires, run as the workflow writes it."""

    def test_only_an_unneeded_approval_may_be_skipped(self):
        workflow = (SOURCE / '.github/workflows/ci.yml').read_text()
        gate = workflow[workflow.index('\n  gate:'):]
        code = textwrap.dedent(re.search(r"<<'CHECK'\n(.*?)\n +CHECK", gate, re.S).group(1))
        for other, compared, lowered, approval, passes in (
                ('success', 'success', 'false', 'skipped', True),
                ('success', 'success', None, 'skipped', True),
                ('success', 'success', 'true', 'success', True),
                ('success', 'success', 'true', 'failure', False),
                ('success', 'success', 'true', 'skipped', False),
                ('success', 'success', 'true', 'cancelled', False),
                ('success', 'failure', None, 'skipped', False),
                ('failure', 'success', 'false', 'skipped', False),
                ('skipped', 'success', 'false', 'skipped', False)):
            with self.subTest(other=other, compared=compared, lowered=lowered, approval=approval):
                results = {'foundation': {'result': other, 'outputs': {}},
                           'protections': {'result': compared, 'outputs': {'lowered': lowered} if lowered else {}},
                           'accept-lowered-protections': {'result': approval, 'outputs': {}}}
                done = subprocess.run([sys.executable, '-c', code], env={**os.environ, 'RESULTS': json.dumps(results)}, capture_output=True)
                self.assertEqual(done.returncode == 0, passes, done.stderr)


if __name__ == '__main__':
    unittest.main()
