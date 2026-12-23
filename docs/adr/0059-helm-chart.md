# ADR 0059 — A Helm chart for Kubernetes

22 December 2026 — proposed, backlog #70.

## Context

Docker Compose was the only supported installation. People who already run a cluster, from a small k3s server at home to a managed one, want to install Scalengi there with one command.

## Decision

- **One chart**, `deploy/helm/scalengi`, whose only required value is `url`. Its version follows `VERSION`. Each release attaches it as `scalengi-chart.tgz`, next to `compose.yml`, with the images of that release.
- **PostgreSQL included** by default, one server and two databases created by the same SQL as Compose, or an external server whose URLs come from a Secret.
- **Migrations as init containers** of the service they belong to. A pre-upgrade job cannot run on the first install, when the database is part of the same release, and a post-install one would deadlock with `--wait`. The `Recreate` strategy stops the old version first, so the order is that of Compose: stop, migrate, start.
- **One Secret, read key by key.** Compose separates the secrets with one user ID per service. In the cluster, each container instead receives, as environment variables, only the keys it uses, and no pod can read the Kubernetes API. The connection URL of a migrator role never reaches a running service.
- **Generated once.** Passwords are generated at the first install, read back on upgrades and kept on uninstall. If the Secret is missing while the data exists, the chart stops rather than generating passwords that would lock the data.
- **The ingress controller is recognized by its pods.** `TRUSTED_PROXY_IPS` accepts names and follows them, but the name of an ordinary Service gives its virtual address, not the address of the pods that connect. The chart creates a headless Service in the controller's namespace, whose name gives exactly these addresses. No range of addresses is trusted, and the Core does not change.
- **One replica** of each service, without a setting for it ([ADR 0042](0042-single-core-process.md)).

## Consequences

- `scripts/test-helm.py` installs the chart on a throwaway k3s: HTTPS, first administrator, upgrade, reinstallation, `restricted` level, external database.
- The chart targets standard Kubernetes, and k3s is the cluster it is tested on. OpenShift is out of scope: it imposes its own user IDs and security rules, and nothing in the chart is there for it.
- Installing needs the right to create a Service in the namespace of the ingress controller, unless that recognition is turned off.
- An upgrade interrupts the service for the time of the migrations, as with Compose.
