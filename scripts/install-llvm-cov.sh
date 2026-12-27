#!/usr/bin/env bash
# cargo-llvm-cov, to measure which Rust lines the tests run (scripts/coverage.py).
set -euo pipefail
version=0.9.4
case "$(uname -s)-$(uname -m)" in
 Linux-x86_64) platform=x86_64-unknown-linux-musl; checksum=bbb821cd0a04d712d80a667724b86139373fdf534e51cdbf158ece6d90613267 ;;
 Linux-aarch64) platform=aarch64-unknown-linux-musl; checksum=b167ba9b715c7d250583b39e7f5c69ede91e68eafe0d40d2b447b13bb4278505 ;;
 Darwin-arm64) platform=aarch64-apple-darwin; checksum=9e913b05b0c9760dd1149be824af3f57aa2f5123d546f6a15f200bd24f48ae21 ;;
 Darwin-x86_64) platform=x86_64-apple-darwin; checksum=00bd9128d1212c7643f7a9251313999f38d4ffa0dc1de309b8a83e92b7c54683 ;;
 *) echo "Unsupported platform" >&2; exit 1 ;;
esac
task_tmp=$(mktemp -d)
trap 'rm -rf "$task_tmp"' EXIT
curl --fail --location --retry 3 --retry-all-errors --connect-timeout 20 --max-time 180 "https://github.com/taiki-e/cargo-llvm-cov/releases/download/v${version}/cargo-llvm-cov-${platform}.tar.gz" -o "$task_tmp/llvm-cov.tar.gz"
python3 - "$task_tmp/llvm-cov.tar.gz" "$checksum" <<'CHECK'
import hashlib,sys
assert hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest() == sys.argv[2], 'Checksum mismatch'
CHECK
tar -xzf "$task_tmp/llvm-cov.tar.gz" -C "$task_tmp" cargo-llvm-cov
mkdir -p .tools
cp "$task_tmp/cargo-llvm-cov" .tools/cargo-llvm-cov
.tools/cargo-llvm-cov llvm-cov --version
