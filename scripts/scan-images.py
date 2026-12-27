"""Scan the images people install, and fail only on what still needs a decision.

A flaw accepted in `config/security-exceptions.json` is shown with its review date and does
not fail. It fails again on that date, or as soon as a fix exists. An acceptance covers one
release only: the one of the images scanned here."""
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
EXCEPTIONS = 'config/security-exceptions.json'
RELEASE = re.compile(r'v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?')
IMAGE = re.compile(r'ghcr.io/[a-z0-9/_.-]+@sha256:[a-f0-9]{64}')


def run(args):
    return subprocess.run(args, cwd=ROOT, check=True, text=True, stdout=subprocess.PIPE).stdout


def watched(releases):
    """The latest stable release, and the latest candidate unless that version is already out."""
    stable, candidates = [], []
    for item in releases:
        match = RELEASE.fullmatch(item['tag_name'])
        if item['draft'] or not match:
            continue
        version = tuple(int(part) for part in match.groups()[:3])
        if match.group(4):
            candidates.append((version, int(match.group(4)), item['tag_name']))
        else:
            stable.append((version, item['tag_name']))
    latest = max(stable, default=None)
    candidate = max(candidates, default=None)
    tags = [latest[1]] if latest else []
    if candidate and (not latest or candidate[0] > latest[0]):
        tags.append(candidate[2])
    return tags


def accepted_for(version, commits, read=run):
    """What was accepted for this version: in the commit it was built from, or since then here."""
    entries = json.loads((ROOT / EXCEPTIONS).read_text())['exceptions']
    for commit in sorted(commits):
        if not re.fullmatch(r'[0-9a-f]{40}', commit):
            raise SystemExit(f'Not a commit: {commit}')
        # Empty for a release older than this file.
        if read(['git', 'ls-tree', '--name-only', commit, EXCEPTIONS]).strip():
            entries += json.loads(read(['git', 'show', f'{commit}:{EXCEPTIONS}']))['exceptions']
    return [entry for entry in entries if entry['release'] == version]


def flaws(report):
    """Every flaw of a Trivy report, with the exact package it is in."""
    if 'Metadata' not in report or 'Results' not in report:
        raise SystemExit('The scanner returned no result')
    for result in report['Results']:
        for item in result.get('Vulnerabilities') or []:
            package = item.get('PkgIdentifier', {}).get('PURL', '')
            yield {'id': item['VulnerabilityID'], 'package': unquote(package.split('?')[0]),
                   'name': f'{item["PkgName"]} {item["InstalledVersion"]}', 'severity': item['Severity'],
                   'fix': item.get('FixedVersion', '')}


def verdict(flaw, accepted, today):
    """(does it fail, why)."""
    reviews = [entry['reviewOn'] for entry in accepted
               if entry['id'] == flaw['id'] and unquote(entry['package']) == flaw['package']]
    if not reviews:
        return True, 'new: not accepted for this release' + (f', fixed in {flaw["fix"]}' if flaw['fix'] else '')
    if flaw['fix']:
        return True, f'accepted, but now fixed in {flaw["fix"]}'
    review = max(reviews)
    if dt.date.fromisoformat(review) <= today:
        return True, f'accepted until {review}: to review'
    return False, f'accepted, to review on {review}'


def main():
    repo = os.environ['REPO']
    today = dt.date.today()
    reports = ROOT / 'reports'
    reports.mkdir(exist_ok=True)
    pages = json.loads(run(['gh', 'api', '--paginate', '--slurp', f'repos/{repo}/releases?per_page=100']))
    tags = watched([item for page in pages for item in page])
    if not tags:
        print('No release published yet: no image to scan.')
    rows, failed = [], False
    for tag in tags:
        images = json.loads(run(['gh', 'release', 'download', tag, '--repo', repo,
                                 '--pattern', 'release-images.json', '--output', '-']))
        if not images:
            raise SystemExit(f'{tag} lists no image')
        accepted = accepted_for(tag[1:].split('-')[0], {item['commit'] for item in images})
        for item in images:
            if not IMAGE.fullmatch(item['image']):
                raise SystemExit(f'{tag}: {item["image"]} is not pinned by digest')
            path = reports / f'{tag}-{item["name"]}.json'
            # Every HIGH and CRITICAL flaw, even without a fix. A scan that cannot run stops here.
            run(['trivy', 'image', '--scanners', 'vuln', '--severity', 'HIGH,CRITICAL',
                 '--format', 'json', '--output', str(path), item['image']])
            found = list(flaws(json.loads(path.read_text())))
            print(f'{tag} {item["name"]}: {len(found)} flaw(s)')
            for flaw in found:
                fails, reason = verdict(flaw, accepted, today)
                failed = failed or fails
                rows.append(f'| {"🔴" if fails else "🟢"} | {tag} {item["name"]} | {flaw["id"]} '
                            f'| {flaw["severity"]} | {flaw["name"]} | {reason} |')
                print(f'::{"error" if fails else "notice"} title={flaw["id"]}::'
                      f'{tag} {item["name"]}, {flaw["name"]}, {flaw["severity"]}: {reason}')
    summary = '\n'.join(['## Published images', '', 'Scanned: ' + (', '.join(tags) or 'nothing published yet') + '.', '',
                         *(['| | Image | Flaw | Severity | Package | Decision |', '| --- | --- | --- | --- | --- | --- |',
                            *rows] if rows else ['No HIGH or CRITICAL flaw.']), ''])
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as output:
            output.write(summary)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
