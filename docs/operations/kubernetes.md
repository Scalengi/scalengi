# Run Scalengi on Kubernetes

The Helm chart installs Scalengi with its own PostgreSQL server, or with yours. It is tested on [k3s](https://k3s.io), whose defaults it uses. You need Helm 3.14 or later, and a cluster running Kubernetes 1.29 or later. The [Exposure](production.md#exposure) advice applies here too: Scalengi is an internal tool.

## Install

Point a name at the cluster, then:

```bash
helm install scalengi https://github.com/Scalengi/scalengi/releases/latest/download/scalengi-chart.tgz \
  --namespace scalengi --create-namespace --set url=https://scalengi.example.org
```

`url` is the exact address people open, without a trailing slash. Sign-in works only there. Helm then prints the command that shows the one-time password of the first administrator, `admin@scalengi.localhost` (`--set adminEmail=…` for another address):

```bash
kubectl -n scalengi logs deployment/scalengi-identity | grep -A2 "administrator created"
```

The first start generates the database passwords and the two encryption keys in the Secret `scalengi`. Everything else has a default: [`values.yaml`](../../deploy/helm/scalengi/values.yaml) lists the settings.

## Certificate

Without a certificate, the ingress controller serves its own, and browsers warn. To use yours:

```bash
kubectl -n scalengi create secret tls scalengi-tls --cert=fullchain.pem --key=key.pem
```

Then add `--set ingress.tlsSecret=scalengi-tls`. With [cert-manager](https://cert-manager.io), set the same `ingress.tlsSecret` and add its annotation, for example `--set ingress.annotations."cert-manager\.io/cluster-issuer"=letsencrypt`: it creates the Secret and renews it.

With Traefik, plain HTTP requests are redirected to the HTTPS address by a middleware. To use your own middlewares instead, set the annotation `traefik.ingress.kubernetes.io/router.middlewares` in `ingress.annotations`.

## Another ingress controller

Rate limits and the list of open sessions need the real address of each person. The Core believes the `X-Forwarded-For` header of the ingress controller only, which it recognizes by its pods. The defaults are those of the Traefik that comes with k3s. For another controller, name its namespace and its pod labels in a values file:

```yaml
ingress:
  className: nginx
  controller:
    namespace: ingress-nginx
    selector:
      app.kubernetes.io/name: ingress-nginx
```

The chart creates a Service without an address in that namespace to follow these pods, so the account that runs Helm needs the right to do it. Otherwise, set `ingress.controller.trust=false` and list the proxies in `trustedProxies`. The controller must send one address in `X-Forwarded-For`, the one it received the request from; a request with a list is refused.

On k3s, the built-in load balancer hides the address of the person from Traefik, and everyone appears with an address of the cluster. Set `externalTrafficPolicy: Local` on the Traefik Service to keep it ([k3s documentation](https://docs.k3s.io/networking/networking-services)).

## Your own PostgreSQL server

Scalengi needs PostgreSQL 18, with two databases and four roles. [`deploy/init-databases.sql`](../../deploy/init-databases.sql) creates them; it reads the four passwords from the environment:

```bash
export SCALENGI_DB_PASSWORD=… SCALENGI_APP_PASSWORD=… SCALENGI_IDENTITY_DB_PASSWORD=… SCALENGI_IDENTITY_APP_PASSWORD=…
psql -h db.example.org -U postgres -f init-databases.sql
```

Put the four connection URLs and the two encryption keys in a Secret, in the namespace of Scalengi:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: scalengi-database
  namespace: scalengi
stringData:
  core-database-url: postgresql://scalengi_app:PASSWORD@db.example.org:5432/scalengi?sslmode=require
  core-migration-url: postgresql://scalengi_migrator:PASSWORD@db.example.org:5432/scalengi?sslmode=require
  identity-database-url: postgresql://identity_app:PASSWORD@db.example.org:5432/scalengi_identity?sslmode=require
  identity-migration-url: postgresql://identity_migrator:PASSWORD@db.example.org:5432/scalengi_identity?sslmode=require
  connector-key: "" # openssl rand -hex 32
  encryption-key: "" # openssl rand -hex 32, another one; without it, nobody can turn on a second factor
```

Then install with `--set postgresql.enabled=false --set existingSecret=scalengi-database`. No database is deployed in the cluster.

## Upgrade

Read the release notes, back up, then:

```bash
helm upgrade scalengi https://github.com/Scalengi/scalengi/releases/latest/download/scalengi-chart.tgz \
  --namespace scalengi --reset-then-reuse-values
```

The settings, the secrets and the data are kept. The old version stops, the migrations run, then the new version starts: expect a short interruption. If a migration fails, the new version does not start; `kubectl -n scalengi logs deployment/scalengi-core -c core-migrate` (or `deployment/scalengi-identity -c identity-migrate`) says why. Going back means restoring the backup, as with [Compose](upgrade.md#skipping-versions).

## Back up

Back up both databases and the Secret together, and store them encrypted, outside the cluster:

```bash
kubectl -n scalengi exec scalengi-database-0 -- pg_dump -U postgres -d scalengi --format=custom > scalengi.dump
kubectl -n scalengi exec scalengi-database-0 -- pg_dump -U postgres -d scalengi_identity --format=custom > scalengi-identity.dump
kubectl -n scalengi get secret scalengi -o yaml > scalengi-secret.yaml
```

To restore, stop the services with `kubectl -n scalengi scale deployment/scalengi-core deployment/scalengi-identity --replicas=0`, run the SQL steps of [Back up and restore](production.md#back-up-and-restore) through `kubectl -n scalengi exec -i scalengi-database-0 --`, then scale both back to 1.

## Uninstall

`helm uninstall scalengi --namespace scalengi` keeps the data and the Secret: installing again with the same names finds them. To delete everything, permanently, delete the namespace: `kubectl delete namespace scalengi`.

## Good to know

- **One replica.** One Core process holds the live collaboration state ([ADR 0042](../adr/0042-single-core-process.md)). Do not scale the deployments.
- **GitOps.** A tool that renders the chart outside the cluster cannot read the generated Secret and would replace it. Create the Secret yourself and set `existingSecret`. With the included server, its keys are `postgres-password`, `core-migrator-password`, `core-password`, `identity-migrator-password`, `identity-password` (letters and digits only) and `connector-key` and `encryption-key` (`openssl rand -hex 32` each).
- **Hardening.** Every pod meets the `restricted` Pod Security level: no root, no capability, a read-only file system and no access to the Kubernetes API. Network policies let only the Core reach the identity service, and only Scalengi reach its database, when the cluster enforces them (k3s does).
- **Private registry.** Copy both images, then set `image.repository` and `imagePullSecrets`.
