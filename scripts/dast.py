#!/usr/bin/env python3
"""Passive ZAP scans against real images and synthetic accounts, never a remote URL."""
import argparse,hashlib,importlib.util,json,subprocess,time,urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('stack_recipe',ROOT/'scripts/test-stack.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
config=json.loads((ROOT/'config/dast.json').read_text())
if config.get('enabled') is not True: raise SystemExit('DAST disabled: release validation cannot succeed')

def addon(entry,folder,attempts=3):
    """Fetch a pinned ZAP add-on before the scan, and refuse any other content."""
    path=folder/entry['url'].rsplit('/',1)[1]
    for attempt in range(1,attempts+1):
        try:
            with urllib.request.urlopen(entry['url'],timeout=60) as response:content=response.read()
            break
        except OSError as error:
            if attempt==attempts:raise SystemExit('ZAP add-on unavailable: '+entry['url']+' ('+str(error)+')')
            time.sleep(5*attempt)
    if hashlib.sha256(content).hexdigest()!=entry['sha256']:raise SystemExit('ZAP add-on differs from its pinned hash: '+entry['url'])
    path.write_bytes(content);path.chmod(0o644)
    return path

output=ROOT/'reports/dast';output.mkdir(parents=True,exist_ok=True)
parser=argparse.ArgumentParser();parser.add_argument('--core-image');parser.add_argument('--identity-image');args=parser.parse_args()
if bool(args.core_image)!=bool(args.identity_image):raise SystemExit('Supply both candidate images')
with module.Stack(args.core_image,args.identity_image,build=not args.core_image) as stack:
    session=stack.smoke()
    mounts=[option for entry in config['zapAddons'] for path in [addon(entry,module.WORK)] for option in ('-v',str(path)+':/zap/plugin/'+path.name+':ro')]
    for mode in ('anonymous','authenticated'):
        folder=module.WORK/('zap-'+mode);folder.mkdir(exist_ok=True);folder.chmod(0o777)
        for stale in ('authentication-proof.json','report.json'):(folder/stale).unlink(missing_ok=True)
        (folder/'fixture.json').write_text(json.dumps(session if mode=='authenticated' else {}))
        args=['docker','run','--rm','--network',module.PROJECT+'_default','-v',str(folder)+':/zap/wrk:rw','-v',str(ROOT/'tests/security/zap-hook.py')+':/zap/hooks.py:ro',*mounts,config['zapImage'],'zap-baseline.py','-t','https://proxy:8443/','--autooff','--hook','/zap/hooks.py','-m','1','-T','5','-J','report.json','-s',
              # Silent: ZAP makes no request of its own (add-on updates, news), so it starts
              # from the add-ons of the pinned image instead of waiting on the internet. It then
              # leaves out the beta passive rules: config/dast.json pins them, mounted above.
              '-z','-silent']
        with (folder/'scan.log').open('wb') as log:
            result=subprocess.run(args,cwd=ROOT,stdout=log,stderr=subprocess.STDOUT,timeout=600)
        log=(folder/'scan.log').read_text(errors='replace')
        for secret in stack.secrets:log=log.replace(secret,'[REDACTED]')
        (output/(mode+'-scan.log')).write_text(log)
        if not (folder/'authentication-proof.json').is_file():
            print(log[-4000:])
            raise SystemExit('ZAP stopped before its start hook ('+mode+' scan, exit '+str(result.returncode)+'); see reports/dast/'+mode+'-scan.log')
        proof=json.loads((folder/'authentication-proof.json').read_text())
        if not proof['betaRules']:raise SystemExit('ZAP ran without its beta passive rules')
        assert proof['seeded'] and proof['authenticated']==(mode=='authenticated')
        report=folder/'report.json'
        if not report.is_file():raise SystemExit('ZAP produced no report')
        value=report.read_text()
        for secret in stack.secrets:value=value.replace(secret,'[REDACTED]')
        (output/(mode+'.json')).write_text(value)
        (output/(mode+'-proof.json')).write_text(json.dumps(proof)+'\n')
        (folder/'fixture.json').unlink(missing_ok=True)
        if result.returncode:
            alerts=[{'id':a.get('pluginid'),'name':a.get('name'),'risk':a.get('riskdesc')} for site in json.loads(value).get('site',[]) for a in site.get('alerts',[])]
            print(json.dumps(alerts,ensure_ascii=False))
            raise SystemExit('ZAP refused '+mode+' scan; see redacted reports/dast')
print('Anonymous and authenticated ZAP baselines passed')
