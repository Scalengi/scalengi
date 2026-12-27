import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

SOURCE = Path(__file__).resolve().parents[2]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, SOURCE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guard = load('guard', 'scripts/guard.py')
migrations = load('check_migrations', 'scripts/check-migrations.py')


def git(root, *args):
    subprocess.run(['git', '-C', str(root), '-c', 'user.name=test', '-c', 'user.email=test@scalengi.invalid',
                    '-c', 'core.hooksPath=/dev/null', *args], check=True, capture_output=True)


class Repository(unittest.TestCase):
    """A small repository with one merged migration, on a work branch, next to an unrelated one."""

    def setUp(self):
        # Git gives its hooks variables that point to the repository being committed: without this,
        # the commits below would land there.
        clean = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        patched = mock.patch.dict(os.environ, clean, clear=True)
        patched.start()
        self.addCleanup(patched.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root, self.other = (Path(self.tmp.name).resolve() / n for n in ('ours', 'other'))
        for root in (self.root, self.other):
            (root / 'db/migrations').mkdir(parents=True)
            (root / 'db/migrations/001-first.sql').write_text('SELECT 1;\n')
            git(root, 'init', '-q', '-b', 'main')
            git(root, 'add', '.')
            git(root, 'commit', '-qm', 'first')
            git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
        git(self.root, 'switch', '-qc', 'fix/something')

    def command(self, text, directory=None):
        return guard.check_command(text, directory or self.root, self.root)


class Commands(Repository):
    def test_refused(self):
        for text in [
            'git commit --no-verify -m "x"',
            'git commit -n -m x',
            'git commit -anm x',
            'git add . && git commit -m x --no-verify',
            'cd db\ngit commit --no-verify',
            'CI=1 timeout 60 git push --no-verify origin fix/something',
            'git -c core.hooksPath=/dev/null commit -m x',
            'git config core.hooksPath /dev/null',
            'git config --unset core.hooksPath',
            'bash -c "git commit --no-verify"',
            'git push origin main',
            'git push --force origin HEAD:main',
            'git push origin +fix/something:refs/heads/main',
            'git push origin --delete main',
            'git push --all',
            'result=$(git push origin main 2>&1)',
            'git push --tags',
            'git push origin v1.4.1',
            'git push origin :refs/tags/v1.4.0',
            'gh pr merge 12 --squash --admin',
            'gh pr comment 12 --body done',
            'gh pr review 12 --approve',
            'gh issue create --title x',
            'gh issue comment 3 -R Scalengi/scalengi --body x',
            'gh api repos/Scalengi/scalengi/issues/3/comments -f body=x',
            'gh release create v1.4.1 archive.tgz',
            'gh release delete v1.4.0 --yes',
            'gh release upload v1.4.0 compose.yml --clobber',
            'gh release delete-asset v1.4.0 compose.yml',
            'gh api -X DELETE repos/Scalengi/scalengi/releases/12',
            'gh api -XPOST repos/Scalengi/scalengi/releases --input release.json',
            'gh api -XDELETE repos/Scalengi/scalengi/git/refs/tags/v1.4.0',
            'gh api repos/Scalengi/scalengi/git/refs -f ref=refs/tags/v1.4.1 -f sha=0',
            'gh api repos/Scalengi/scalengi/git/tags -f tag=v1.4.1',
            'gh api -XPOST repos/Scalengi/scalengi/issues/3/comments',
            'gh api repos/Scalengi/scalengi/actions/runs/5/pending_deployments -f state=approved',
            'gh api -XPOST repos/{owner}/{repo}/actions/runs/5/pending_deployments --input approval.json',
            "gh api graphql -f query='mutation { approveDeployments(input: {}) { clientMutationId } }'",
            'docker volume prune -f',
            'docker system prune -af --volumes',
            'docker compose down -v',
        ]:
            with self.subTest(text):
                self.assertIsNotNone(self.command(text))

    def test_allowed(self):
        for text in [
            'git commit -m "never use --no-verify"',
            'git commit -m --no-verify',
            'git commit -mnote',
            'git commit -am note',
            "git commit -F - <<'EOF'\nIt's about git push origin main\ngit commit --no-verify\nEOF",
            "cat > notes.md <<EOF\ngit push origin main\nEOF\ngit status",
            'grep -rn "git push origin main" docs; echo "a; git push --tags"',
            "git status # don't git push",
            'git push -u origin fix/something',
            'git push',
            'git push --force-with-lease origin fix/something',
            'git push -n origin fix/main',
            'git config core.hooksPath .githooks',
            'git config --get core.hooksPath',
            'git fetch origin main && git rebase origin/main',
            'gh pr create --title x --body-file body.md',
            'gh pr view 12 --comments',
            'gh pr merge 12 --squash',
            'gh pr edit 12 --add-assignee somebody',
            'gh issue view 3',
            'gh issue comment 3 -R Scalengi/another --body x',
            'gh api repos/Scalengi/scalengi/pulls/3/comments',
            'gh api -X GET repos/Scalengi/scalengi/issues/3/comments -f per_page=5',
            'gh release view v1.4.0',
            'gh release list',
            'gh release edit v1.4.0 --notes-file notes.md',
            'gh release create v1 -R Scalengi/another',
            'gh api repos/Scalengi/scalengi/releases/latest',
            'gh api -XGET repos/Scalengi/scalengi/releases -f per_page=5',
            'gh api -X PATCH repos/Scalengi/scalengi/releases/12 -f body=x',
            'gh api repos/Scalengi/scalengi/git/refs/tags/v1.4.0',
            'gh api repos/Scalengi/scalengi/actions/runs/5/pending_deployments',
            'gh workflow run release.yml -f channel=candidate',
            'docker compose -p scalengi-workspace-test -f deploy/compose.database.yml down -v',
            'docker compose down',
            '',
        ]:
            with self.subTest(text):
                self.assertIsNone(self.command(text))

    def test_a_push_without_a_branch_follows_the_current_one(self):
        self.assertIsNone(self.command('git push origin HEAD'))
        git(self.root, 'switch', '-q', 'main')
        self.assertIsNotNone(self.command('git push'))
        self.assertIsNotNone(self.command('git push origin HEAD'))

    def test_another_repository_keeps_its_own_rules(self):
        for text in [f'git -C {self.other} push origin main', f'cd {self.other} && git push origin main']:
            self.assertIsNone(self.command(text))
        self.assertIsNotNone(self.command(f'git -C {self.root} push origin main', self.other))

    def test_a_worktree_is_the_same_repository(self):
        worktree = self.root.parent / 'worktree'
        git(self.root, 'worktree', 'add', '-qb', 'feat/else', str(worktree))
        self.assertIsNotNone(self.command('git push origin main', worktree))
        self.assertIsNotNone(guard.check_file(str(worktree / 'db/migrations/001-first.sql'), root=self.root))


class Files(Repository):
    def test_a_merged_migration_is_refused_and_a_new_one_is_not(self):
        self.assertIn('new migration', guard.check_file('db/migrations/001-first.sql', self.root, self.root))
        self.assertIsNone(guard.check_file('db/migrations/002-second.sql', self.root, self.root))
        self.assertIsNone(guard.check_file('db/other.sql', self.root, self.root))
        self.assertIsNone(guard.check_file(str(self.other / 'db/migrations/001-first.sql'), root=self.root))
        self.assertIsNone(guard.check_file('/nowhere/at/all.sql', root=self.root))

    def test_ci_refuses_a_merged_migration_that_changed_or_disappeared(self):
        path = self.root / 'db/migrations/001-first.sql'
        (self.root / 'db/migrations/002-second.sql').write_text('SELECT 2;\n')
        self.assertEqual(migrations.changed_since('origin/main', self.root), [])
        path.write_text('SELECT 3;\n')
        self.assertEqual(migrations.changed_since('origin/main', self.root), ['db/migrations/001-first.sql'])
        path.unlink()
        self.assertEqual(migrations.changed_since('origin/main', self.root), ['db/migrations/001-first.sql'])

    def test_a_migration_merged_after_the_branch_started_is_not_missing(self):
        git(self.root, 'switch', '-q', 'main')
        (self.root / 'db/migrations/002-second.sql').write_text('SELECT 2;\n')
        git(self.root, 'add', '.')
        git(self.root, 'commit', '-qm', 'second')
        git(self.root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
        git(self.root, 'switch', '-q', 'fix/something')
        self.assertEqual(migrations.changed_since('origin/main', self.root), [])


class Actions(Repository):
    """The forms in which assistants describe an action."""

    MERGED = 'db/migrations/001-first.sql'

    def action(self, **action):
        return guard.check_action({'cwd': str(self.root), **action}, self.root)

    def patch(self, *lines):
        return '\n'.join(['*** Begin Patch', *lines, '*** End Patch', ''])

    def test_a_patch_is_read_like_an_edit(self):
        change = ['@@', '-SELECT 1;', '+SELECT 2;']
        for name, lines in {
            'update': [f'*** Update File: {self.MERGED}', *change],
            'second file': ['*** Update File: README.md', *change, f'*** Update File: {self.MERGED}', *change],
            'delete': [f'*** Delete File: {self.MERGED}'],
            'overwrite': [f'*** Add File: {self.MERGED}', '+SELECT 2;'],
            'move away': [f'*** Update File: {self.MERGED}', '*** Move to: db/migrations/002-first.sql'],
            'move over': ['*** Update File: notes.sql', f'*** Move to: {self.MERGED}'],
            'absolute': [f'*** Update File: {self.root / self.MERGED}', *change],
        }.items():
            patch = self.patch(*lines)
            with self.subTest(name):
                self.assertIn('new migration', self.action(tool_name='apply_patch', tool_input={'command': patch}) or '')
                shell = f"apply_patch <<'PATCH'\n{patch}PATCH"
                self.assertIn('new migration', self.action(tool_name='Bash', tool_input={'command': shell}) or '')

    def test_a_unified_diff_is_read_like_an_edit(self):
        for old, new in [(f'a/{self.MERGED}', f'b/{self.MERGED}'), (f'a/{self.MERGED}', '/dev/null'), (self.MERGED, self.MERGED)]:
            diff = f'--- {old}\n+++ {new}\n@@ -1 +1 @@\n-SELECT 1;\n+SELECT 2;\n'
            with self.subTest(new):
                self.assertIn('new migration', self.action(tool_input={'command': f"git apply <<'EOF'\n{diff}EOF"}) or '')

    def test_a_patch_elsewhere_is_allowed_and_its_text_is_not_a_command(self):
        patch = self.patch('*** Add File: db/migrations/002-second.sql', '+SELECT 2;',
                           '*** Update File: docs/notes.md', '@@', '+git push origin main',
                           f'+*** Update File: {self.MERGED}', "+it's")
        self.assertIsNone(self.action(tool_name='apply_patch', tool_input={'command': patch}))

    def test_a_command_in_words_or_outside_tool_input(self):
        self.assertIsNotNone(self.action(tool_input={'command': ['bash', '-lc', 'git push origin main']}))
        self.assertIsNone(self.action(tool_input={'command': ['git', 'commit', '-m', 'about; git push origin main']}))
        self.assertIsNotNone(self.action(command='git push origin main'))
        self.assertIsNotNone(self.action(file_path=self.MERGED))
        self.assertIsNone(self.action())


class Hook(unittest.TestCase):
    """The command written in the settings, run the way an assistant runs it."""

    def run_hook(self, action, project=SOURCE):
        entry = json.loads((SOURCE / '.claude/settings.json').read_text())['hooks']['PreToolUse'][0]
        self.assertEqual(entry['matcher'], 'Bash|Edit|Write|NotebookEdit')
        return subprocess.run(['sh', '-c', entry['hooks'][0]['command']], input=json.dumps(action), text=True,
                              capture_output=True, env={'PATH': '/usr/bin:/bin:/usr/local/bin', 'CLAUDE_PROJECT_DIR': str(project)})

    def test_exit_codes(self):
        action = {'tool_name': 'Bash', 'cwd': str(SOURCE), 'tool_input': {'command': 'git commit --no-verify'}}
        refused = self.run_hook(action)
        self.assertEqual(refused.returncode, 2)
        self.assertIn('hooks are never skipped', refused.stderr)
        action['tool_input']['command'] = 'git status'
        self.assertEqual(self.run_hook(action).returncode, 0)

    def test_a_branch_without_the_script_does_not_block_everything(self):
        with tempfile.TemporaryDirectory() as empty:
            self.assertEqual(self.run_hook({'tool_input': {'command': 'git status'}}, empty).returncode, 0)


if __name__ == '__main__':
    unittest.main()
