"""Contrôle HTTP du core réellement démarré, sans données ou credentials client."""
import json
import sys
import urllib.request

base = sys.argv[1]
for path in ('/health/live', '/health/ready'):
    with urllib.request.urlopen(base + path, timeout=5) as response:
        assert response.status == 200 and json.load(response) == {'status': 'ok'}
with urllib.request.urlopen(base + '/api/v1/platform', timeout=5) as response:
    assert json.load(response) == {'name': 'Scalengi', 'coreApiVersion': 1, 'modules': []}
    assert response.headers['X-Content-Type-Options'] == 'nosniff'
with urllib.request.urlopen(base + '/', timeout=5) as response:
    html = response.read().decode()
    assert '<title>Scalengi</title>' in html and '/assets/' in html
    assert "frame-ancestors 'none'" in response.headers['Content-Security-Policy']
print('Core HTTP, contracts, shell and security headers verified')
