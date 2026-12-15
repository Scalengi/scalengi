# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on this repository. Do not post it in a public discussion, and do not include real customer data in a report.

We acknowledge a report within five working days and keep you informed until it is fixed. Once a fix is released, we credit reporters who wish to be named.

## Supported versions

Scalengi is in its first public version. Only the latest release receives security fixes.

## Scope

In scope: the web application, the Core API, the identity service, the database migrations and the deployment files of this repository.

Out of scope: the one-machine settings of `compose.yml` (plain HTTP, open to the local network), denial of service by volume, and findings that need an already compromised server or administrator account.

## How Scalengi is built

- Server-side permissions on every read, search, export and live session; the organization always comes from the session.
- PostgreSQL row-level security, with a runtime role that owns no table and runs no DDL.
- Revocable server sessions, HttpOnly and SameSite cookies, CSRF and Origin checks, progressive delays on failed sign-ins.
- A strict Content Security Policy: scripts only from the application's own origin.
- Secret scanning on every commit, and dependency audits for npm and Cargo.

## Deployment

Scalengi is an internal tool and is not hardened to face the Internet directly. Run it on a private network, behind a TLS reverse proxy and a VPN or zero-trust access proxy, with single sign-on and MFA. [Production](docs/operations/production.md#exposure) lists the recommended setup.
