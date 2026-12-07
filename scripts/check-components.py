"""Exécute tous les contrôles déclarés, sans shell ni saut silencieux."""
import json
import subprocess
from control import ROOT, validate

errors = validate()
if errors:
    raise SystemExit('\n'.join(errors))
components = json.loads((ROOT / 'config/components.json').read_text())['components']
for component in components:
    for step in ('lint', 'typecheck', 'test', 'build', 'audit', 'contracts', 'parity'):
        print(f'{component["name"]}: {step}', flush=True)
        subprocess.run(component['checks'][step], cwd=ROOT / component['path'], check=True, timeout=900)
if not components:
    print('Socle documentaire uniquement : aucun test applicatif exécuté.')
