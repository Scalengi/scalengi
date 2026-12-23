# Platform versioning

`VERSION` is the source of the SemVer version of the internal components. `scripts/check-version.py` refuses any difference with their manifests and the Cargo lockfile of the workspace, and with the Helm chart. The standalone Modeling package keeps its own published version and archive integrity.

Compatible fixes increment the patch (1.0.1, and so on); new capabilities increment the minor version; incompatible changes to a public contract (API, configuration, data format) increment the major version. A version in the code is not a production validation. The `Release` workflow publishes either a candidate `v<version>-rc.<run-id>` (prerelease, no SemVer tag) or the stable version `v<version>` with the image tags `<version>`, `<major>.<minor>` and `<major>`. In both cases the tags are added only to digests that were scanned, signed, verified and tested in the same run. The release notes of a stable version are its section of `CHANGELOG.md`, in English.

Before tagging, the release installs the previous stable release from its published `compose.yml`, fills it and upgrades it to the new images (`scripts/test-upgrade.py`); a release that cannot upgrade its predecessor is not published. 1.0.0 has no predecessor.
