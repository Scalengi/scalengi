# Scalengi Web

The Web application uses React, TypeScript and Vite. See the repository [README](../../README.md) for the local installation and [Development and tests](../../docs/foundations/running-workspace.md) for the full workspace.

Features expose a controlled public entry point. Diagram rendering and gestures belong to the versioned Modeling package; the host owns organization access, persistence and business links. Inventory is part of this repository.

Run `pnpm --filter @scalengi/web dev` for the development server after starting the Core on port 4000. Build contracts before their consumers. `pnpm --filter @scalengi/web build:core` produces the edition without Feedback; Inventory remains in the Core.

Visible text uses the French, English and Spanish catalogs. Host styles stay inside their Scalengi scope and do not restyle Modeling internals. See [Code standards](../../docs/foundations/code-standards.md) and [Design system](../../docs/foundations/design-system.md).
