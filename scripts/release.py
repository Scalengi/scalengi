"""Build, scan, sign and publish the container images of one release.

Nothing is deployed. Each image is pushed by digest only, scanned, signed, its
signature verified, and the whole set is exercised by the DAST suite. Only then
are tags added, on those same digests, and the GitHub release created:

- RELEASE_CHANNEL=candidate: tag `<version>-rc.<n>` and prerelease `v<version>-rc.<n>`, where n
  counts the candidates of that version from 1;
- RELEASE_CHANNEL=stable: tags `<version>`, `<major>.<minor>` and `<major>` (the last two
  only when no higher release exists on that line) and release `v<version>`, whose notes
  are the version's section of CHANGELOG.md.

There is never a `latest` tag.
"""
import json
import os
import re
import subprocess
from pathlib import Path

from control import ROOT, accepted_flaws, validate

PLATFORMS = ('linux/amd64', 'linux/arm64')

SEMVER = re.compile(r'(\d+)\.(\d+)\.(\d+)')


def run(args, capture=False):
    result = subprocess.run(args, cwd=ROOT, check=True, timeout=1800, text=True, capture_output=capture)
    return result.stdout if capture else None


def released_versions():
    """Stable versions already tagged in the repository, as integer triples."""
    tags = run(['git', 'tag', '--list', 'v*'], capture=True).split()
    return [tuple(map(int, m.groups())) for m in (SEMVER.fullmatch(t[1:]) for t in tags) if m]


def next_candidate(version):
    """The number of the next candidate of a version: 1, then one more than the last."""
    tags = run(['git', 'tag', '--list', f'v{version}-rc.*'], capture=True).split()
    return candidate_number(version, tags)


def candidate_number(version, tags):
    pattern = re.compile(rf'v{re.escape(version)}-rc\.(\d+)')
    # Candidates once numbered by run id are ignored: numbering restarts at 1.
    numbers = [int(m.group(1)) for m in map(pattern.fullmatch, tags) if m and len(m.group(1)) < 6]
    return max(numbers, default=0) + 1


def stable_tags(version, existing):
    """The SemVer tags of a stable version; moving tags never go back to an older release."""
    major, minor, patch = version
    tags = [f'{major}.{minor}.{patch}']
    if not any(v[:2] == (major, minor) and v > version for v in existing):
        tags.append(f'{major}.{minor}')
    if not any(v[0] == major and v > version for v in existing):
        tags.append(f'{major}')
    return tags


def changelog_section(text, version):
    """The body of `## <version>` in CHANGELOG.md, without its heading."""
    match = re.search(rf'^## {re.escape(version)}\b.*?$(.*?)(?=^## |\Z)', text, re.M | re.S)
    if not match or not match.group(1).strip():
        raise SystemExit(f'CHANGELOG.md has no section for {version}: write the release notes first')
    return match.group(1).strip()


def release_notes(channel, version, manifest, repo):
    if channel == 'stable':
        body = changelog_section((ROOT / 'CHANGELOG.md').read_text(), version)
    else:
        body = (f'Release candidate for {version}. The images were scanned, signed and verified, '
                'then exercised by the DAST suite; nothing is promoted or installed automatically.')
    rows = '\n'.join(f'| `{entry["name"]}` | `{entry["image"]}` |' for entry in manifest)
    identity = f'https://github.com/{repo}/.github/workflows/release.yml@refs/heads/main'
    return (f'{body}\n\n## Images\n\n| Component | Image |\n| --- | --- |\n{rows}\n\n'
            f'Verify a signature with Cosign 3.1.3 or later:\n\n```sh\ncosign verify \\\n'
            f"  --certificate-identity '{identity}' \\\n"
            "  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \\\n"
            "  'IMAGE'\n```\n")


def main():
    errors = validate(release=True)
    if errors:
        raise SystemExit('\n'.join(errors))
    repo = os.environ['REPO']
    commit = os.environ['COMMIT']
    channel = os.environ.get('RELEASE_CHANNEL', 'candidate')
    if channel not in ('candidate', 'stable'):
        raise SystemExit(f'Unknown release channel: {channel}')
    version = (ROOT / 'VERSION').read_text().strip()
    parsed = SEMVER.fullmatch(version)
    if not parsed:
        raise SystemExit('VERSION must be a stable SemVer version (X.Y.Z)')
    existing = released_versions()
    if channel == 'stable':
        if tuple(map(int, parsed.groups())) in existing:
            raise SystemExit(f'v{version} is already released: bump VERSION first')
        # Fail before building anything when the notes are missing.
        changelog_section((ROOT / 'CHANGELOG.md').read_text(), version)
        tags = stable_tags(tuple(map(int, parsed.groups())), existing)
        release = f'v{version}'
    else:
        candidate = next_candidate(version)
        tags = [f'{version}-rc.{candidate}']
        release = f'v{version}-rc.{candidate}'

    report = ROOT / 'reports'
    report.mkdir(exist_ok=True)
    # JSON is YAML: Trivy reads the package and the date of an entry from a .yaml file only.
    accepted = report / 'accepted-flaws.yaml'
    accepted.write_text(json.dumps(accepted_flaws(ROOT, version), indent=2) + '\n')
    # Before any image is built: a chart that does not package stops the release early.
    chart = package_chart(report, tags[0])
    manifest = []
    for component in json.loads((ROOT / 'config/components.json').read_text())['components']:
        if not component.get('publish', True):
            continue
        name = component['name']
        repository = f'ghcr.io/{repo.lower()}/{name}'
        metadata = report / f'{name}-build.json'
        # Pushed by digest only: no tag points at it before it is scanned, signed and tested.
        # One multi-platform image per component: Intel/AMD and ARM (Apple Silicon, Graviton).
        run(['docker', 'buildx', 'build', '--pull', '--no-cache', '--provenance=mode=max', '--sbom=true',
             '--platform', ','.join(PLATFORMS),
             '--output', f'type=image,name={repository},push-by-digest=true,name-canonical=true,push=true',
             '--metadata-file', str(metadata),
             '--file', component.get('dockerfile', component['path'] + '/Dockerfile'),
             component.get('buildContext', component['path'])])
        digest = json.loads(metadata.read_text())['containerimage.digest']
        image = f'{repository}@{digest}'
        for platform in PLATFORMS:
            arch = platform.split('/')[1]
            run(['trivy', 'image', '--platform', platform, '--scanners', 'vuln', '--severity', 'HIGH,CRITICAL',
                 '--ignorefile', str(accepted), '--show-suppressed', '--exit-code', '1', image])
            run(['trivy', 'image', '--platform', platform, '--format', 'spdx-json',
                 '--output', str(report / f'{name}-{arch}-sbom.spdx.json'), image])
        # Signs the index and each platform image it lists.
        run(['cosign', 'sign', '--yes', '--recursive', image])
        identity = f'https://github.com/{repo}/.github/workflows/release.yml@refs/heads/main'
        run(['cosign', 'verify', '--certificate-identity', identity,
             '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com', image])
        manifest.append({'name': name, 'repository': repository, 'digest': digest, 'image': image,
                         'commit': commit, 'cosign': '3.1.3'})
    images = {entry['name']: entry['image'] for entry in manifest}
    # Exercise the exact scanned and signed artifacts before any tag or release exists.
    run(['python3', 'scripts/dast.py', '--core-image', images['core-api'], '--identity-image', images['identity-api']])
    # An installation of the latest stable release upgrades to these images (from 1.0.1 on).
    previous = max((v for v in existing if v < tuple(map(int, parsed.groups()))), default=None)
    if previous:
        run(['python3', 'scripts/test-upgrade.py', '--from-version', '.'.join(map(str, previous)),
             '--core-image', images['core-api'], '--identity-image', images['identity-api']])

    # Tags are added on the same digests, without rebuilding; the signature stays valid.
    for entry in manifest:
        for tag in tags:
            reference = f'{entry["repository"]}:{tag}'
            run(['docker', 'buildx', 'imagetools', 'create', '--tag', reference, entry['image']])
            tagged = run(['docker', 'buildx', 'imagetools', 'inspect', reference, '--format', '{{.Manifest.Digest}}'],
                         capture=True).strip()
            if tagged != entry['digest']:
                raise SystemExit(f'{reference} points at {tagged}, not at the verified {entry["digest"]}')
        entry['tags'] = tags
    (report / 'release-images.json').write_text(json.dumps(manifest, indent=2) + '\n')
    notes = report / 'release-notes.md'
    notes.write_text(release_notes(channel, version, manifest, repo))
    compose = report / 'compose.yml'
    compose.write_text(pinned_compose((ROOT / 'compose.yml').read_text(), tags[0]))
    title = f'Scalengi {version}' if channel == 'stable' else f'Scalengi {version} release candidate {candidate}'
    run(['gh', 'release', 'create', release, '--repo', repo, '--target', commit, '--title', title,
         '--notes-file', str(notes), *(['--prerelease'] if channel == 'candidate' else []),
         str(compose), str(chart), str(report / 'release-images.json'), *map(str, report.glob('*-sbom.spdx.json'))])


def package_chart(report, tag):
    """The Helm chart as a release asset: its version and its images are this release's tag."""
    run(['helm', 'package', 'deploy/helm/scalengi', '--version', tag, '--app-version', tag,
         '--destination', str(report)])
    # A constant name, so that releases/latest/download always finds it, like compose.yml.
    return (report / f'scalengi-{tag}.tgz').rename(report / 'scalengi-chart.tgz')


def pinned_compose(text, tag):
    """The root compose.yml as a release asset: its images default to this release's tag."""
    pinned, count = re.subn(r'\$\{SCALENGI_VERSION:-[^}]+\}', '${SCALENGI_VERSION:-' + tag + '}', text)
    if count == 0:
        raise SystemExit('compose.yml has no ${SCALENGI_VERSION:-...} image tag to pin')
    return pinned


if __name__ == '__main__':
    main()
