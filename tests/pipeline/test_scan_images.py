"""The daily scan of the published images: what it scans and what turns it red."""
import contextlib
import datetime as dt
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('scan_images', SOURCE / 'scripts/scan-images.py')
scan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scan)

TODAY = dt.date(2027, 1, 1)
ACCEPTED = {'id': 'CVE-2026-0001', 'package': 'pkg:deb/debian/libc6@2.41-12%2Bdeb13u6', 'release': '1.4.0',
            'reviewOn': '2027-01-24'}
FOUND = {'VulnerabilityID': 'CVE-2026-0001', 'PkgName': 'libc6', 'InstalledVersion': '2.41-12+deb13u6',
         'PkgIdentifier': {'PURL': 'pkg:deb/debian/libc6@2.41-12%2Bdeb13u6?arch=amd64&distro=debian-13.8'},
         'Severity': 'HIGH', 'Status': 'affected'}


class Watched(unittest.TestCase):
    @staticmethod
    def tags(*names):
        return scan.watched([{'tag_name': name, 'draft': False} for name in names])

    def test_a_candidate_counts_until_its_version_is_released(self):
        self.assertEqual(self.tags('v1.4.0-rc.1', 'v1.4.0-rc.10', 'v1.4.0-rc.2', 'v1.3.0', 'v1.2.0'),
                         ['v1.3.0', 'v1.4.0-rc.10'])
        self.assertEqual(self.tags('v1.4.0', 'v1.4.0-rc.1', 'v1.3.0'), ['v1.4.0'])

    def test_the_highest_version_wins_over_the_most_recent(self):
        self.assertEqual(self.tags('v1.3.2', 'v1.10.0', 'v1.9.0'), ['v1.10.0'])

    def test_drafts_and_no_release(self):
        self.assertEqual(scan.watched([{'tag_name': 'v1.0.0', 'draft': True}]), [])


class Verdict(unittest.TestCase):
    def fails(self, today=TODAY, accepted=(ACCEPTED,), **changes):
        flaw = next(scan.flaws({'Metadata': {}, 'Results': [{'Vulnerabilities': [{**FOUND, **changes}]}]}))
        return scan.verdict(flaw, accepted, today)

    def test_the_accepted_flaw_passes_and_gives_its_review_date(self):
        self.assertEqual(self.fails(), (False, 'accepted, to review on 2027-01-24'))

    def test_another_flaw_or_another_package_version_fails(self):
        self.assertTrue(self.fails(VulnerabilityID='CVE-2026-0002')[0])
        self.assertTrue(self.fails(PkgIdentifier={'PURL': 'pkg:deb/debian/libc6@2.41-13?arch=amd64'})[0])
        self.assertTrue(self.fails(PkgIdentifier={})[0])
        self.assertTrue(self.fails(accepted=())[0])

    def test_it_fails_again_on_its_review_date_or_once_fixed(self):
        self.assertFalse(self.fails(today=dt.date(2027, 1, 23))[0])
        self.assertTrue(self.fails(today=dt.date(2027, 1, 24))[0])
        failed, reason = self.fails(FixedVersion='2.41-13')
        self.assertTrue(failed)
        self.assertIn('2.41-13', reason)

    def test_an_empty_report_is_not_a_clean_one(self):
        with self.assertRaises(SystemExit):
            list(scan.flaws({}))


class Run(unittest.TestCase):
    """main() with the releases, the images and the scanner replaced by fixtures."""

    def scan(self, vulnerabilities, here=(), built_with=()):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'config').mkdir()
            (root / scan.EXCEPTIONS).write_text(json.dumps({'exceptions': list(here)}))
            images = [{'name': 'core-api', 'commit': 'a' * 40, 'image': 'ghcr.io/scalengi/x@sha256:' + 'b' * 64}]

            def run(args):
                if args[:2] == ['gh', 'api']:
                    return json.dumps([[{'tag_name': 'v1.4.0', 'draft': False}]])
                if args[:2] == ['gh', 'release']:
                    return json.dumps(images)
                if args[:2] == ['git', 'ls-tree']:
                    return scan.EXCEPTIONS
                if args[:2] == ['git', 'show']:
                    return json.dumps({'exceptions': list(built_with)})
                Path(args[args.index('--output') + 1]).write_text(
                    json.dumps({'Metadata': {}, 'Results': [{'Vulnerabilities': vulnerabilities}]}))
                return ''

            output = io.StringIO()
            summary = root / 'summary.md'
            with patch.object(scan, 'ROOT', root), patch.object(scan, 'run', run), \
                    patch.object(scan.accepted_for, '__defaults__', (run,)), \
                    patch.dict(os.environ, {'REPO': 'Scalengi/scalengi', 'GITHUB_STEP_SUMMARY': str(summary)}), \
                    contextlib.redirect_stdout(output):
                code = scan.main()
            return code, output.getvalue() + summary.read_text()

    # Far enough for the fixture never to expire while the tests are maintained.
    LASTING = {**ACCEPTED, 'reviewOn': '2999-01-01'}

    def test_only_the_accepted_flaw_is_green_and_named(self):
        code, text = self.scan([FOUND], here=[self.LASTING])
        self.assertEqual(code, 0)
        self.assertIn('CVE-2026-0001', text)
        self.assertIn('2999-01-01', text)

    def test_the_acceptance_of_the_release_survives_the_next_one_in_preparation(self):
        # The list on main has moved on to 1.5.0; the images people run are still 1.4.0.
        moved = [{**self.LASTING, 'release': '1.5.0'}]
        self.assertEqual(self.scan([FOUND], here=moved, built_with=[self.LASTING])[0], 0)
        self.assertEqual(self.scan([FOUND], here=moved)[0], 1)

    def test_a_new_flaw_beside_the_accepted_one_is_red(self):
        code, text = self.scan([FOUND, {**FOUND, 'VulnerabilityID': 'CVE-2026-9999'}], here=[self.LASTING])
        self.assertEqual(code, 1)
        self.assertIn('::error title=CVE-2026-9999', text)
        self.assertNotIn('::error title=CVE-2026-0001', text)

    def test_no_flaw_is_green(self):
        self.assertEqual(self.scan([])[0], 0)
