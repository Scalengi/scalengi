"""The release script: tags, notes, the pinned compose.yml and the order of its steps."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(SOURCE / 'scripts'))
spec = importlib.util.spec_from_file_location('release', SOURCE / 'scripts/release.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class Tags(unittest.TestCase):
    def test_first_release_takes_every_moving_tag(self):
        self.assertEqual(release.stable_tags((1, 0, 0), []), ['1.0.0', '1.0', '1'])

    def test_a_fix_on_an_older_line_never_moves_newer_tags(self):
        existing = [(1, 0, 0), (1, 1, 0), (2, 0, 0)]
        self.assertEqual(release.stable_tags((1, 0, 1), existing), ['1.0.1', '1.0'])
        self.assertEqual(release.stable_tags((1, 1, 1), existing), ['1.1.1', '1.1', '1'])
        self.assertEqual(release.stable_tags((2, 0, 1), existing), ['2.0.1', '2.0', '2'])


class Candidates(unittest.TestCase):
    def test_candidates_are_numbered_from_one_per_version(self):
        self.assertEqual(release.candidate_number('1.0.0', []), 1)
        self.assertEqual(release.candidate_number('1.0.0', ['v1.0.0-rc.1', 'v1.0.0-rc.2', 'v1.0.1-rc.7']), 3)
        self.assertEqual(release.candidate_number('1.0.1', ['v1.0.0-rc.2']), 1)

    def test_a_candidate_named_after_a_run_id_does_not_count(self):
        self.assertEqual(release.candidate_number('1.0.0', ['v1.0.0-rc.47918314866']), 1)


class Notes(unittest.TestCase):
    def test_the_section_of_the_version_without_its_heading(self):
        text = '# Changelog\n\n## 1.0.1 — 2027-01-10\n\nFixes.\n\n## 1.0.0 — 2026-12-06\n\nFirst.\n'
        self.assertEqual(release.changelog_section(text, '1.0.1'), 'Fixes.')
        self.assertEqual(release.changelog_section(text, '1.0.0'), 'First.')

    def test_a_missing_or_empty_section_stops_the_release(self):
        with self.assertRaises(SystemExit):
            release.changelog_section('## 1.0.0\n\nFirst.\n', '1.0.1')
        with self.assertRaises(SystemExit):
            release.changelog_section('## 1.0.1\n\n## 1.0.0\n\nFirst.\n', '1.0.1')

    def test_the_repository_changelog_has_notes_for_its_version(self):
        version = (SOURCE / 'VERSION').read_text().strip()
        self.assertTrue(release.changelog_section((SOURCE / 'CHANGELOG.md').read_text(), version))


class Compose(unittest.TestCase):
    def test_the_release_asset_defaults_every_image_to_the_release_tag(self):
        pinned = release.pinned_compose((SOURCE / 'compose.yml').read_text(), '1.0.1')
        self.assertIn('/core-api:${SCALENGI_VERSION:-1.0.1}', pinned)
        self.assertIn('/identity-api:${SCALENGI_VERSION:-1.0.1}', pinned)
        self.assertNotIn('${SCALENGI_VERSION:-1.0.0}', pinned)

    def test_a_compose_file_without_a_version_default_is_refused(self):
        with self.assertRaises(SystemExit):
            release.pinned_compose('image: ghcr.io/scalengi/scalengi/core-api:1.0.0\n', '1.0.1')


class Steps(unittest.TestCase):
    """main() with every external command recorded instead of run."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / 'config').mkdir()
        shutil.copy(SOURCE / 'config/components.json', self.root / 'config/components.json')
        shutil.copy(SOURCE / 'compose.yml', self.root / 'compose.yml')
        (self.root / 'config/security-exceptions.json').write_text(json.dumps({'exceptions': [
            {'id': 'CVE-2026-0001', 'package': 'pkg:deb/debian/libc6@2.41-1', 'release': '1.0.1',
             'reason': 'test', 'reviewOn': '2027-01-24'}]}))
        (self.root / 'CHANGELOG.md').write_text('## 1.0.1\n\nFixes.\n\n## 1.0.0\n\nFirst.\n')

    def tearDown(self):
        self.tmp.cleanup()

    def release(self, version, tags, channel):
        (self.root / 'VERSION').write_text(version + '\n')
        calls = []

        def run(args, capture=False):
            calls.append(args)
            if args[:2] == ['git', 'tag']:
                return '\n'.join(tags)
            if args[:3] == ['docker', 'buildx', 'build']:
                metadata = Path(args[args.index('--metadata-file') + 1])
                metadata.write_text(json.dumps({'containerimage.digest': 'sha256:' + metadata.stem[:6]}))
            if args[:2] == ['helm', 'package']:
                (self.root / 'reports' / f"scalengi-{args[args.index('--version') + 1]}.tgz").touch()
            if 'inspect' in args:
                # The digest the build wrote for this image: `<name>-build.json` gives its first six letters.
                return 'sha256:' + args[4].split('/')[-1].split(':')[0][:6] + '\n'
            return None

        environment = {'REPO': 'Scalengi/scalengi', 'COMMIT': 'abc', 'RELEASE_CHANNEL': channel}
        with patch.object(release, 'ROOT', self.root), patch.object(release, 'run', run), \
                patch.object(release, 'validate', lambda release: []), patch.dict(os.environ, environment):
            release.main()
        return calls

    @staticmethod
    def index(calls, predicate):
        return next(i for i, call in enumerate(calls) if predicate(call))

    def test_tags_come_only_after_scan_signature_dast_and_upgrade(self):
        calls = self.release('1.0.1', ['v1.0.0'], 'stable')
        first_tag = self.index(calls, lambda c: 'imagetools' in c and 'create' in c)
        for step in ['trivy', 'cosign', 'scripts/dast.py', 'scripts/test-upgrade.py']:
            self.assertLess(self.index(calls, lambda c, s=step: s in c), first_tag, step)
        upgrade = calls[self.index(calls, lambda c: 'scripts/test-upgrade.py' in c)]
        self.assertEqual(upgrade[upgrade.index('--from-version') + 1], '1.0.0')
        self.assertEqual(calls[-1][:3], ['gh', 'release', 'create'])
        self.assertIn('v1.0.1', calls[-1])
        self.assertNotIn('--prerelease', calls[-1])
        pinned = (self.root / 'reports/compose.yml').read_text()
        self.assertIn('${SCALENGI_VERSION:-1.0.1}', pinned)
        self.assertIn(str(self.root / 'reports/scalengi-chart.tgz'), calls[-1])

    def test_every_scan_blocks_on_all_but_the_flaws_accepted_for_this_release(self):
        for version, accepted in [('1.0.1', ['CVE-2026-0001']), ('1.0.2', [])]:
            (self.root / 'CHANGELOG.md').write_text(f'## {version}\n\nFixes.\n')
            scans = [c for c in self.release(version, ['v1.0.0'], 'candidate') if c[0] == 'trivy' and '--exit-code' in c]
            self.assertEqual(len(scans), 4)
            for scan in scans:
                self.assertEqual(scan[scan.index('--severity') + 1], 'HIGH,CRITICAL')
                self.assertEqual(scan[scan.index('--exit-code') + 1], '1')
                listed = json.loads(Path(scan[scan.index('--ignorefile') + 1]).read_text())['vulnerabilities']
                self.assertEqual([entry['id'] for entry in listed], accepted)

    def test_the_first_release_has_nothing_to_upgrade_from(self):
        calls = self.release('1.0.0', [], 'stable')
        self.assertFalse(any('scripts/test-upgrade.py' in c for c in calls))
        tags = [c[c.index('--tag') + 1].split(':')[-1] for c in calls if '--tag' in c]
        self.assertEqual(sorted(set(tags)), ['1', '1.0', '1.0.0'])

    def test_a_candidate_is_a_prerelease_with_one_tag(self):
        calls = self.release('1.0.1', ['v1.0.0', 'v1.0.1-rc.1'], 'candidate')
        tags = {c[c.index('--tag') + 1].split(':')[-1] for c in calls if '--tag' in c}
        self.assertEqual(tags, {'1.0.1-rc.2'})
        self.assertIn('--prerelease', calls[-1])
        self.assertIn('v1.0.1-rc.2', calls[-1])
        self.assertIn('Scalengi 1.0.1 release candidate 2', calls[-1])

    def test_an_already_released_version_stops_before_any_build(self):
        with self.assertRaises(SystemExit):
            self.release('1.0.0', ['v1.0.0'], 'stable')
        self.assertFalse((self.root / 'reports').exists())


if __name__ == '__main__':
    unittest.main()
