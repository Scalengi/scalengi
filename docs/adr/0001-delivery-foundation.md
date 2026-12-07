# ADR 0001 — Management and delivery foundation

Date: 6 October 2026. Accepted for the requested preparatory foundation; application choices unchanged.

The platform lives in a single repository; no former repository is renamed or copied. Diagram/Modeling, Views and Inventory stay independent.

GitHub Actions pipeline, full commit SHAs, minimal permissions, separation between pull request reads and publication from main. Python 3.12 for the foundation checks, with no third-party dependency; no framework is imposed. A mandatory component registry and lint, type, test, build, audit, contract and parity checks. Adding unregistered code fails.

Release candidates on request from main, GHCR images by digest, blocking HIGH/CRITICAL scans, SPDX SBOM, BuildKit provenance and Cosign 3.1.3 with strict verification. No `latest` tag and no automatic deployment. Keyless signing writes metadata to Rekor; before the first publication, confirm this is acceptable for this private repository or define a private signing service in an ADR.

A fresh rebuild produces a new candidate; it never replaces an image that is already installed. Promotion waits for parity tests, DAST, restore and the owner's approval. The target deployment (SaaS or customer), the secret manager and the RPO/RTO objectives remain open.

Consequences: the foundation can be verified immediately, and the absence of an application is stated explicitly. Runtime protections cannot be declared implemented before their tests. Reviewed at the first integration and at every change of hosting.
