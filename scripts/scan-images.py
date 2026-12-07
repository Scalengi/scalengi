import json
import re
import subprocess
import sys
from pathlib import Path

images = json.loads(Path(sys.argv[1]).read_text())
failed = False
for item in images:
    image = item['image']
    if not re.fullmatch(r'ghcr.io/[a-z0-9/_.-]+@sha256:[a-f0-9]{64}', image):
        raise SystemExit('Référence image non immuable')
    # Rapport large, gate HIGH/CRITICAL, même sans correction : politique Scalengi.
    result = subprocess.run(['trivy', 'image', '--scanners', 'vuln', '--severity', 'HIGH,CRITICAL', '--exit-code', '1', image], check=False)
    failed = failed or result.returncode != 0
raise SystemExit(1 if failed else 0)
