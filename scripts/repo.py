"""Navigation déterministe par métadonnées, sans indexer le contenu ou les secrets."""
import argparse
import json
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
MAP = 'config/repository-map.json'


def load(root=ROOT):
    path = root / MAP
    if path.stat().st_size > 65536:
        raise ValueError('Carte trop volumineuse : limite de 64 Kio')
    return json.loads(path.read_text())


def validate(data, root=ROOT):
    if not isinstance(data, dict) or data.get('schemaVersion') != 1:
        return ['Version/format de carte inconnu']
    entries = data.get('entries')
    if not isinstance(entries, list) or not entries or len(entries) > 100:
        return ['La carte doit contenir 1 à 100 entrées']
    errors = []
    documents = set()
    known = set()
    graph = {}
    for item in entries:
        if not isinstance(item, dict):
            errors.append('Entrée invalide')
            continue
        name = item.get('id')
        if not isinstance(name, str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}', name):
            errors.append('Identifiant invalide')
            continue
        if name in known:
            errors.append(f'Identifiant dupliqué : {name}')
        known.add(name)
        if item.get('status') not in ('active', 'planned'):
            errors.append(f'Statut absent/invalide : {name}')
        if not isinstance(item.get('purpose'), str) or not 1 <= len(item['purpose']) <= 240:
            errors.append(f'Responsabilité absente/trop longue : {name}')
        for field in ('keywords', 'paths', 'dependsOn'):
            values = item.get(field)
            if not isinstance(values, list) or len(values) > 25 or not all(isinstance(v, str) and v for v in values):
                errors.append(f'{field} invalide : {name}')
        paths = item.get('paths', [])
        if isinstance(paths, list):
            if not paths:
                errors.append(f'Aucun point d’entrée : {name}')
            for value in paths:
                if not isinstance(value, str):
                    continue
                path = Path(value)
                forbidden = any(part in ('.git', '.aws', '.tools', 'node_modules') or part.startswith('.env') for part in path.parts)
                if path.is_absolute() or '..' in path.parts or value in ('.', '') or forbidden:
                    errors.append(f'Chemin interdit : {name}: {value}')
                elif not (root / path).resolve().is_relative_to(root.resolve()):
                    errors.append(f'Chemin sortant du dépôt : {name}: {value}')
                elif not (root / path).exists():
                    errors.append(f'Chemin absent : {name}: {value}')
                else:
                    target = root / path
                    candidates = target.rglob('*.md') if target.is_dir() else [target]
                    for candidate in candidates:
                        if candidate.suffix == '.md' and candidate.resolve().is_relative_to(root.resolve()):
                            documents.add(candidate)
        deps = item.get('dependsOn', [])
        graph[name] = deps if isinstance(deps, list) and all(isinstance(v, str) for v in deps) else []
    for name, deps in graph.items():
        for dep in deps:
            if dep not in known:
                errors.append(f'Dépendance inconnue : {name} → {dep}')
    for document in documents:
        for link in re.findall(r'\[[^\]]*\]\(([^)]+)\)', document.read_text()):
            parsed = urlsplit(link)
            if parsed.scheme or not parsed.path:
                continue
            target = (document.parent / unquote(parsed.path)).resolve()
            if not target.is_relative_to(root.resolve()) or not target.exists():
                errors.append(f'Lien local absent/hors dépôt : {document.relative_to(root)}: {link}')
    visited, stack = set(), set()

    def visit(name):
        if name in stack:
            errors.append(f'Cycle de dépendances déclarées : {name}')
            return
        if name in visited:
            return
        stack.add(name)
        for dep in graph.get(name, []):
            visit(dep)
        stack.remove(name)
        visited.add(name)

    for name in graph:
        visit(name)
    return errors


def normalize(value):
    return ''.join(c for c in unicodedata.normalize('NFKD', value.casefold()) if not unicodedata.combining(c))


def search(entries, query):
    query = normalize(query)
    return [item for item in entries if query in normalize(' '.join([item['id'], item['purpose'], *item['keywords']]))][:20]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('list')
    commands.add_parser('check')
    show = commands.add_parser('show')
    show.add_argument('topic')
    find = commands.add_parser('find')
    find.add_argument('query')
    args = parser.parse_args(argv)
    try:
        data = load()
        errors = validate(data)
        if errors:
            raise ValueError('\n'.join(errors))
    except (OSError, ValueError, TypeError) as error:
        print(f'Carte invalide : {error}', file=sys.stderr)
        return 1
    if args.command == 'check':
        print(f'Carte vérifiée : {len(data["entries"])} entrées ; graphe déclaratif uniquement.')
    elif args.command == 'show':
        item = next((item for item in data['entries'] if item['id'] == args.topic), None)
        if item is None:
            print('Domaine inconnu ; consulter list.', file=sys.stderr)
            return 1
        print(f'{item["id"]} [{item["status"]}] — {item["purpose"]}')
        print('Dépendances autorisées : ' + ', '.join(item['dependsOn']))
        print('Mots clés : ' + ', '.join(item['keywords']))
        if item.get('legacyReference'):
            print('Référence historique (non importée) : ' + item['legacyReference'])
        print('Chemins ciblés :')
        for path in item['paths']:
            print('  ' + path)
    else:
        items = data['entries'] if args.command == 'list' else search(data['entries'], args.query)
        if not items:
            print('Aucune correspondance ; élargir le terme ou utiliser list.')
        for item in items:
            print(f'{item["id"]} [{item["status"]}] — {item["purpose"]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
