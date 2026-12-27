"""Every test file of the repository runs in CI: a file that no series runs fails here."""
import importlib.util
from pathlib import Path
import re
import sys
import unittest
from unittest import mock

SOURCE = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('test_workspace', SOURCE / 'scripts/test-workspace.py')
workspace = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workspace)
# Shared helpers, not checks.
E2E_HELPERS = {'fixtures.mjs'}
# The open core build is not what a release ships: CI alone checks it.
CI_ONLY = {'core-edition.mjs', 'core-edition.test.ts'}


def series(workflow):
    """The test-workspace.py calls of a workflow, each as its list of flags."""
    content = (SOURCE / '.github/workflows' / workflow).read_text()
    return [line.split() for line in re.findall(r'python3 scripts/test-workspace\.py(.*)', content)]


def files_run(workflow):
    """Names of the test files those calls run, read from the commands themselves."""
    found = set()
    for flags in series(workflow):
        calls = [[f'--{name}-browser'] for name in workspace.RECIPES] if '--recipes' in flags else [flags]
        for call in calls:
            with mock.patch.object(sys, 'argv', ['test-workspace.py', *(call or ['--base'])]):
                for command in [workspace.main_command({'SCALENGI_CORE_API_BINARY': 'x'}), *workspace.follow_ups()]:
                    found.update(Path(word).name for word in command if word.endswith(('.mjs', '.test.ts')))
    # The other scripts a workflow runs name their files literally.
    content = (SOURCE / '.github/workflows' / workflow).read_text()
    for script in set(re.findall(r'python3 (scripts/[\w-]+\.py)', content)) - {'scripts/test-workspace.py'}:
        found.update(re.findall(r'tests/e2e/([\w-]+\.mjs)', (SOURCE / script).read_text()))
    return found


class Series(unittest.TestCase):
    def setUp(self):
        directory = mock.patch.object(workspace, 'INTEGRATION', SOURCE / workspace.INTEGRATION)
        directory.start()
        self.addCleanup(directory.stop)

    def test_every_file_runs_in_ci_and_before_a_release(self):
        written = {path.name for path in (SOURCE / 'services/core-api/tests/integration').glob('*.test.ts')
                   if 'the Telemetry extension' != workspace.NOT_IN_BASE.get(path.name.removesuffix('.test.ts'))}
        written |= {path.name for path in (SOURCE / 'tests/e2e').glob('*.mjs')} - E2E_HELPERS
        self.assertGreater(len(written), 80)
        for workflow, elsewhere in (('ci.yml', set()), ('release.yml', CI_ONLY)):
            missing = written - files_run(workflow) - elsewhere
            self.assertEqual(sorted(missing), [], f'{workflow} never runs these test files')

    def test_integration_files_are_all_in_that_folder(self):
        tests = SOURCE / 'services/core-api/tests'
        nested = [str(path.relative_to(tests)) for path in tests.rglob('*.test.ts')
                  if path.parent not in (tests, tests / 'integration')]
        self.assertEqual(nested, [], 'No series runs a test file in another folder')

    def test_skipped_or_focused_tests_are_refused(self):
        pattern = re.compile(r'\b(?:it|test|describe)\.(?:skip|only|todo)\b|\bx(?:it|describe)\(')
        folders = ['services/core-api/tests', 'apps/web/tests', 'packages/contracts/tests', 'tests']
        found = [f'{path.relative_to(SOURCE)}:{number}' for folder in folders
                 for path in sorted((SOURCE / folder).rglob('*')) if path.suffix in ('.ts', '.tsx', '.mjs')
                 for number, line in enumerate(path.read_text().splitlines(), 1) if pattern.search(line)]
        self.assertEqual(found, [], 'A skipped or focused test hides others')


if __name__ == '__main__':
    unittest.main()
