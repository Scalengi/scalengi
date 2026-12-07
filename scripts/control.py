"""Gates du socle : aucune validation applicative implicite."""
import argparse
import datetime as dt
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]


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
        # pull_request_target only in a workflow that never touches the PR's code.
        if 'pull_request_target' in content and re.search(r'actions/checkout|\bref:|head\.sha|head_ref', content):
            errors.append(f'Exécution PR privilégiée interdite : {path.name}')
        if 'permissions:' not in content or 'timeout-minutes:' not in content:
            errors.append(f'Permissions/délai manquants : {path.name}')
        if 'continue-on-error: true' in content:
            errors.append(f'Échec masqué : {path.name}')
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
    exceptions = json.loads((root / 'config/security-exceptions.json').read_text())['exceptions']
    for item in exceptions:
        if not all(item.get(key) for key in ('id', 'reason', 'owner', 'scope', 'reviewOn')):
            errors.append('Exception incomplète')
            continue
        try:
            review = dt.date.fromisoformat(item['reviewOn'])
            if review <= today or review > today + dt.timedelta(days=90):
                errors.append(f'Exception expirée ou réexamen trop lointain : {item["id"]}')
        except ValueError:
            errors.append('Date de réexamen invalide')
    # Le registre ne désactive jamais un scanner ; il trace uniquement une décision.
    if release and not components:
        errors.append('Aucune application enregistrée : livraison interdite')
    if release and exceptions:
        errors.append('Exceptions présentes : adapter explicitement le gate scanner avant release')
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
    args = parser.parse_args()
    errors = validate(release=args.release)
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        sys.exit(1)
    print('Socle vérifié ; couverture applicative : ' + str(len(json.loads((ROOT / 'config/components.json').read_text())['components'])) + ' composant(s).')
