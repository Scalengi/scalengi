#!/usr/bin/env bash
set -euo pipefail
version=0.75.0
case "$(uname -s)-$(uname -m)" in
 Linux-x86_64) platform=Linux-64bit; checksum=c6e65abddb348e25f10549df887045629cf28cc72453cd1c63acb717316b3f3f ;;
 Darwin-arm64) platform=macOS-ARM64; checksum=4a77108cccf8e55c8d6823e1e759939a622277e66cd0daa3c1fc621ed69e4568 ;;
 Darwin-x86_64) platform=macOS-64bit; checksum=291edaa9778acbe4693d067b5ad60ee11570e5ac68296e85595417528ca641e4 ;;
 *) echo "Plateforme non prise en charge" >&2; exit 1 ;;
esac
# Fetch the official versioned release directly: get.trivy.dev is not needed.
# A failed download or an unexpected archive must prevent every scan.
task_tmp=$(mktemp -d)
trap 'rm -rf "$task_tmp"' EXIT
curl --fail --location --retry 3 --retry-all-errors --connect-timeout 20 --max-time 180 "https://github.com/aquasecurity/trivy/releases/download/v${version}/trivy_${version}_${platform}.tar.gz" -o "$task_tmp/trivy.tar.gz"
python3 - "$task_tmp/trivy.tar.gz" "$checksum" <<'CHECK'
import hashlib,sys
assert hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest() == sys.argv[2], 'Empreinte invalide'
CHECK
tar -xzf "$task_tmp/trivy.tar.gz" -C "$task_tmp" trivy
mkdir -p .tools
cp "$task_tmp/trivy" .tools/trivy
.tools/trivy --version
