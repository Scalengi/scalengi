"""Gates du socle : aucune validation applicative implicite."""
import argparse
import datetime as dt
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]


# In minutes: three days.
MINIMUM_RELEASE_AGE = 4320


def approval_errors(environment):
    """The environment must wait for a person, whoever started the run."""
    errors = []
    name = environment.get('name', 'release')
    if not any(rule.get('type') == 'required_reviewers' and rule.get('reviewers')
               for rule in environment.get('protection_rules', [])):
        errors.append(f"Environnement {name} : aucune approbation n'est exigée")
    if environment.get('can_admins_bypass') is not False:
        errors.append(f"Environnement {name} : un administrateur peut passer outre l'approbation")
    return errors


def read_exceptions(root):
    return json.loads((root / 'config/security-exceptions.json').read_text())['exceptions']


def accepted_flaws(root, version):
    """The flaws accepted for this release, as a Trivy ignore file; every other one still blocks."""
    return {'vulnerabilities': [
        {'id': item['id'], 'purls': [item['package']], 'expired_at': item['reviewOn'] + 'T00:00:00Z',
         'statement': item['reason']}
        for item in read_exceptions(root) if item['release'] == version]}


def validate(root=ROOT, release=False, today=None):
    today = today or dt.date.today()
    errors = []
    required = ['SECURITY.md', 'docs/foundations/architecture.md',
                'docs/pipeline.md',
                'docs/operations/exploitation.md', '.github/CODEOWNERS']
    for name in required:
        if not (root / name).is_file():
            errors.append(f'Document obligatoire absent : {name}')
    for path in (root / '.github/workflows').glob('*.yml'):
        content = path.read_text()
        for action in re.findall(r'uses:\s*([^\s#]+)', content):
            if not re.fullmatch(r'[\w./-]+@[0-9a-f]{40}', action):
                errors.append(f'Action non figée : {path.name}: {action}')
        # It runs with write access on an outsider's pull request; GitHub blocks it by default.
        if 'pull_request_target' in content:
            errors.append(f'Exécution PR privilégiée interdite : {path.name}')
        if 'permissions:' not in content or 'timeout-minutes:' not in content:
            errors.append(f'Permissions/délai manquants : {path.name}')
        if 'continue-on-error: true' in content:
            errors.append(f'Échec masqué : {path.name}')
    age = re.search(r'^minimumReleaseAge: (\d+)$', (root / 'pnpm-workspace.yaml').read_text(), re.M)
    if not age or int(age.group(1)) < MINIMUM_RELEASE_AGE:
        errors.append('pnpm-workspace.yaml : minimumReleaseAge doit rester à trois jours ou plus')
    data = json.loads((root / 'config/components.json').read_text())
    if data.get('schemaVersion') != 1:
        errors.append('Version de registre inconnue')
    components = data.get('components', [])
    registered = set()
    names = set()
    for item in components:
        name = item.get('name', '')
        if not re.fullmatch(r'[a-z][a-z0-9-]*', name) or name in names:
            errors.append(f'Nom invalide/dupliqué : {name}')
        names.add(name)
        path = root / item.get('path', '')
        if not path.resolve().is_relative_to(root.resolve()) or not path.is_dir():
            errors.append(f'Chemin invalide : {name}')
        registered.add(path.resolve())
        for step in ('lint', 'typecheck', 'test', 'build', 'audit', 'contracts', 'parity'):
            command = item.get('checks', {}).get(step)
            if not isinstance(command, list) or not command or not all(isinstance(x, str) and x for x in command):
                errors.append(f'Contrôle {step} absent : {name}')
        if release and item.get('publish', True) and not (root / item.get('dockerfile', str(Path(item.get('path', '')) / 'Dockerfile'))).is_file():
            errors.append(f'Dockerfile absent : {name}')
    for group in ('apps', 'services', 'packages'):
        for manifest in (root / group).rglob('*'):
            if manifest.name in ('package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod') and 'node_modules' not in manifest.parts:
                if manifest.parent.resolve() not in registered:
                    errors.append(f'Composant hors pipeline : {manifest.relative_to(root)}')
    exceptions = read_exceptions(root)
    version = (root / 'VERSION').read_text().strip() if release and exceptions else None
    for item in exceptions:
        if not all(item.get(key) for key in ('id', 'package', 'release', 'reason', 'owner', 'scope', 'reviewOn')):
            errors.append('Exception incomplète')
            continue
        # One flaw, in one exact version of one package, for one release: nothing wider.
        if not re.fullmatch(r'CVE-\d{4}-\d{4,}', item['id']) or not re.fullmatch(r'pkg:[a-z]+/[\w./%-]+@[\w.%~-]+', item['package']) \
                or not re.fullmatch(r'\d+\.\d+\.\d+', item['release']):
            errors.append(f'Exception trop large : {item["id"]}')
        if release and item['release'] != version:
            errors.append(f'Exception prévue pour {item["release"]}, pas pour {version} : {item["id"]} à revérifier')
        try:
            review = dt.date.fromisoformat(item['reviewOn'])
            if review <= today or review > today + dt.timedelta(days=90):
                errors.append(f'Exception expirée ou réexamen trop lointain : {item["id"]}')
        except ValueError:
            errors.append('Date de réexamen invalide')
    if release and not components:
        errors.append('Aucune application enregistrée : livraison interdite')
    if release and not (root / 'services/extensions/telemetry/Cargo.toml').is_file():
        # The public export must not release drafts whose licensing decisions are pending.
        for name in ['LICENSE', 'CLA.md']:
            path = root / name
            if not path.is_file() or not path.read_text().strip():
                errors.append(f'Publication publique interdite : {name} absent ou vide')
    return errors


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--release', action='store_true')
    parser.add_argument('--approval', action='store_true', help='reads a GitHub environment on standard input')
    args = parser.parse_args()
    errors = approval_errors(json.load(sys.stdin)) if args.approval else validate(release=args.release)
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        sys.exit(1)
    if args.approval:
        print('Un accord est exigé.')
        sys.exit(0)
    print('Socle vérifié ; couverture applicative : ' + str(len(json.loads((ROOT / 'config/components.json').read_text())['components'])) + ' composant(s).')
