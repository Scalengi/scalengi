# Vendored packages

This folder holds the exact archive of the Scalengi Modeling package that the web application and the Core API tests install, so that a clone builds without access to a package registry.

| Archive | Source | Release |
| --- | --- | --- |
| `scalengi-modeling-1.3.0.tgz` | [Scalengi/scalengi-modeling](https://github.com/Scalengi/scalengi-modeling) | 1.3.0, local candidate: replace it with the published archive before a release |

`modeling-candidate-1.3.0.json` records the archive's SHA-256, source commit and license dates. `pnpm-lock.yaml` pins its SHA-512 integrity, and `python3 scripts/check-modeling-license.py` checks the license it carries.

To move to a new Modeling release, download the archive from its GitHub release, check its SHA-256 against the published checksums, replace the file here, update the two `file:` dependencies (`apps/web`, `services/core-api`) and the candidate record, then run `pnpm install` and the full checks.
