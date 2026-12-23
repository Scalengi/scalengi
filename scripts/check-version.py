#!/usr/bin/env python3
"""Platform release version is independent from document and autonomous package versions."""
from pathlib import Path
import json,re
root=Path(__file__).resolve().parents[1]
version=(root/'VERSION').read_text().strip()
assert re.fullmatch(r'0\.[1-9]\d*\.\d+|[1-9]\d*\.\d+\.\d+',version),'Invalid platform version'
for p in [root/'package.json',*root.glob('apps/*/package.json'),*root.glob('packages/*/package.json'),*root.glob('services/*/package.json')]:
    assert json.loads(p.read_text())['version']==version,f'Version drift: {p}'
for p in root.glob('services/*/Cargo.toml'):
    package=p.read_text().split('[package]',1)[1].split('\n[',1)[0]
    name=re.search(r'^name = "([^"]+)"$',package,re.M).group(1)
    assert re.search(r'^version = "'+re.escape(version)+'"$',package,re.M),f'Version drift: {p}'
    lock=(root/'Cargo.lock').read_text()
    assert re.search(r'\[\[package\]\]\nname = "'+re.escape(name)+r'"\nversion = "'+re.escape(version)+'"',lock),f'Lock version drift: {p}'
chart=(root/'deploy/helm/scalengi/Chart.yaml').read_text()
for key in ['version','appVersion']:
    assert re.search(rf'^{key}: '+re.escape(version)+'$',chart,re.M),f'Version drift: deploy/helm/scalengi/Chart.yaml ({key})'
print('Platform release version verified: '+version)
