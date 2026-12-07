#!/usr/bin/env python3
"""Verify the license and conversion compatibility of the exact Modeling archive."""
import hashlib
import json
import sys
import tarfile
from datetime import date
from pathlib import Path

root = Path(__file__).resolve().parents[1]
policy = json.loads((root / "licensing/policy.json").read_text())
manifest = json.loads((root / "apps/web/package.json").read_text())
archive = (root / "apps/web" / manifest["dependencies"]["@scalengi/modeling"].removeprefix("file:")).resolve()
if archive.parent != root / "vendor":
    raise SystemExit("Modeling archive must be pinned in vendor")
with tarfile.open(archive) as package:
    def read(name):
        member = package.getmember("package/" + name)
        if not member.isfile() or member.size > 1_000_000:
            raise SystemExit("Invalid license metadata: " + name)
        return package.extractfile(member).read().decode()
    bundled = json.loads(read("package.json"))
    model = json.loads(read("release-license.json"))
    for name in ["NOTICE", "THIRD_PARTY_NOTICES.txt", "LICENSE-AGPL-3.0.txt"]:
        if not read(name).strip():
            raise SystemExit("Missing license text: " + name)
    grant = (root / "licensing/additional-use-grant.txt").read_text()
    if grant not in read("LICENSE") or grant not in (root / "LICENSE").read_text():
        raise SystemExit("Core and Modeling production grants differ")
if bundled["license"] != "BUSL-1.1":
    raise SystemExit("Modeling must not offer AGPL rights before conversion")
for key in ["license", "changeLicense", "conversionYears"]:
    if model[key] != policy[key]:
        raise SystemExit("License policies differ: " + key)
if model["version"] != bundled["version"]:
    raise SystemExit("Archive version and license metadata differ")

def conversion(value):
    first = value["firstPublicRelease"]
    changed = value["changeDate"]
    if first is None and changed is None:
        return None
    first, changed = date.fromisoformat(first), date.fromisoformat(changed)
    # A calendar anniversary; February 29 becomes February 28 if needed.
    try:
        latest = first.replace(year=first.year + value["conversionYears"])
    except ValueError:
        latest = first.replace(year=first.year + value["conversionYears"], day=28)
    if changed > latest or changed < first:
        raise SystemExit("Invalid BSL conversion date")
    return changed

core_date, model_date = conversion(policy), conversion(model)
if "--publication" in sys.argv and (core_date is None or model_date is None):
    raise SystemExit("Public release dates must be recorded before publication")
if core_date is not None and (model_date is None or model_date > core_date):
    raise SystemExit("Modeling conversion must not be later than Core conversion")
print("Modeling " + bundled["version"] + ": license/production grant aligned; " +
      ("unpublished candidate, no public dates asserted" if core_date is None else "conversion dates verified"))
print("Archive SHA-256: " + hashlib.sha256(archive.read_bytes()).hexdigest())
