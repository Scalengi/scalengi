# Start here

Start with [README.md](README.md) to try Scalengi locally, or [CONTRIBUTING.md](CONTRIBUTING.md) to work on the code.

- [Architecture and domain boundaries](docs/foundations/architecture.md)
- [Code standards](docs/foundations/code-standards.md)
- [Development and integration tests](docs/foundations/running-workspace.md)
- [Install in production, first administrator and exposure](docs/operations/production.md)
- [Operations and recovery](docs/operations/exploitation.md)
- [Identity operations](docs/operations/identity-postgresql.md)
- [Security reporting](SECURITY.md)

Use `python3 scripts/repo.py list` and `python3 scripts/repo.py show <domain>` to locate a domain's contracts and implementation. The repository map is a navigation aid; the separate architecture checks verify imports and layer boundaries.

The public distribution contains the platform, Modeling, Inventory and Feedback. Commercial extensions such as Telemetry are distributed separately. PostgreSQL owns durable state and authorization.
