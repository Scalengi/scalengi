#!/usr/bin/env python3
"""Negative/positive regression of the real secret scanner, with synthetic data only."""
import json, subprocess, tempfile
from pathlib import Path
root=Path(__file__).resolve().parents[1]
binary=root/'.tools/gitleaks'
with tempfile.TemporaryDirectory(prefix='scalengi-ingestion-rule-') as folder:
    folder=Path(folder);inputs=folder/'inputs';inputs.mkdir();report=folder/'report.json'
    (inputs/'example.txt').write_text('Authorization: Bearer $SCALENGI_INGESTION_KEY\n')
    command=[str(binary),'dir',str(inputs),'--config',str(root/'.gitleaks.toml'),'--no-banner','--redact','--report-format','json','--report-path',str(report)]
    clean=subprocess.run(command,capture_output=True)
    if clean.returncode!=0:raise SystemExit('Secret scanner must accept the placeholder and run successfully')
    (inputs/'synthetic.txt').write_text('sgi_'+'1'*32+'_'+'a'*64+'\n')
    blocked=subprocess.run(command,capture_output=True)
    if blocked.returncode!=1:raise SystemExit('Secret scanner did not block the synthetic ingestion credential')
    findings=json.loads(report.read_text())
    if not any(item['RuleID']=='scalengi-ingestion-key' for item in findings):raise SystemExit('Dedicated ingestion-key rule did not match')
print('Secret scanner regression passed: synthetic ingestion key blocked, placeholder accepted; no real credentials used')
