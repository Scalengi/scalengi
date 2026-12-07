#!/usr/bin/env bash
set -euo pipefail
version=8.30.1
case "$(uname -s)-$(uname -m)" in
 Linux-x86_64) platform=linux_x64; checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
 Darwin-arm64) platform=darwin_arm64; checksum=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
 Darwin-x86_64) platform=darwin_x64; checksum=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
 *) echo "Plateforme non prise en charge" >&2; exit 1 ;;
esac
task_tmp=$(mktemp -d)
trap 'rm -rf "$task_tmp"' EXIT
curl --fail --location --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v${version}/gitleaks_${version}_${platform}.tar.gz" -o "$task_tmp/gitleaks.tar.gz"
python3 - "$task_tmp/gitleaks.tar.gz" "$checksum" <<'CHECK'
import hashlib,sys
assert hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest() == sys.argv[2], 'Empreinte invalide'
CHECK
tar -xzf "$task_tmp/gitleaks.tar.gz" -C "$task_tmp" gitleaks
mkdir -p .tools
cp "$task_tmp/gitleaks" .tools/gitleaks
.tools/gitleaks version
