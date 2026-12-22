"""Seed actual authenticated API traffic; the synthetic session never leaves this test origin."""
import json
from pathlib import Path

def zap_started(zap, target):
    fixture=json.loads(Path('/zap/wrk/fixture.json').read_text())
    if fixture.get('cookie'):
        for label,header,value in [('session','Cookie',fixture['cookie']),('organization','X-Organization-Id',fixture['organization'])]:
            zap.replacer.add_rule(label,'true','REQ_HEADER','false',header,value,url=r'^https://proxy:8443/.*')
        body=zap.urlopen(target+'api/v1/workspace')
        if not json.loads(body).get('user'):
            raise RuntimeError('DAST authenticated session was not verified')
        for path in ['api/v1/catalogs','api/v1/inventories','api/v1/processes']:
            body=zap.urlopen(target+path)
            if 'error' in json.loads(body): raise RuntimeError('Authenticated seed request failed')
    beta=sum(rule['quality'].lower()=='beta' for rule in zap.pscan.scanners)
    Path('/zap/wrk/authentication-proof.json').write_text(json.dumps({'authenticated':bool(fixture.get('cookie')),'seeded':True,'betaRules':beta}))
    return zap,target
