#!/usr/bin/env bash
# Helm, to check, test and package the chart of deploy/helm/scalengi.
set -euo pipefail
version=4.3.3
case "$(uname -s)-$(uname -m)" in
 Linux-x86_64) platform=linux-amd64; checksum=6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656 ;;
 Linux-aarch64) platform=linux-arm64; checksum=4df87b2eb63600185b960efb3eb16524e4cc50a0165555943639fae4ca462637 ;;
 Darwin-arm64) platform=darwin-arm64; checksum=f9159afca8952e25e7fd4f9b74b07cb402b11a6c38c5366f930cfd2ef27f5462 ;;
 Darwin-x86_64) platform=darwin-amd64; checksum=5507653dc84c6df03802241446486777b421737ea15cf16f5bc59db8b31244fe ;;
 *) echo "Unsupported platform" >&2; exit 1 ;;
esac
task_tmp=$(mktemp -d)
trap 'rm -rf "$task_tmp"' EXIT
curl --fail --location --retry 3 --retry-all-errors --connect-timeout 20 --max-time 180 "https://get.helm.sh/helm-v${version}-${platform}.tar.gz" -o "$task_tmp/helm.tar.gz"
python3 - "$task_tmp/helm.tar.gz" "$checksum" <<'CHECK'
import hashlib,sys
assert hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest() == sys.argv[2], 'Checksum mismatch'
CHECK
tar -xzf "$task_tmp/helm.tar.gz" -C "$task_tmp" "$platform/helm"
mkdir -p .tools
cp "$task_tmp/$platform/helm" .tools/helm
.tools/helm version --short
