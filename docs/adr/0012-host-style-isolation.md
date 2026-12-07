# ADR 0012 — Host styles and package mounting

10 October 2026 — accepted for increment 13.

Modeling's shapes, pictograms, sizes, connections, properties and React Flow controls belong to its package. The host owns navigation, header, the sized container, theme and business extensions. Internal fixes are made in the independent repository and consumed through a versioned distribution; no local CSS fork.

All host visual rules use `@scope ([data-scalengi-ui]) to ([data-scalengi-package])`. The React root carries `data-scalengi-ui`. The package's mount point carries `data-scalengi-package`, with no styles aimed at its descendants. A business slot rendered by Scalengi opens a nested `data-scalengi-ui` scope: its own controls take the host styles again. No iframe or Shadow DOM is added, so native events, React context, collaboration and focus are kept.

Only the `:root` tokens and theme and the `body` margin, colour and background stay global. Inheriting the document's colours and font is allowed; the package sets its own typography. Public Modeling variables `--primary`, `--card`, `--border`, `--foreground`, `--sidebar-background` as HSL components; the private names `--sd-*` and the selectors `.sd-*` and `.react-flow*` are forbidden in the host. Its public style sheet is imported unchanged.

The PostCSS guard analyses every Web source style sheet, the scopes, imports and global rules, with refusal tests. It complements the TypeScript and Rust boundaries. Packages that inject a portal outside their mount point will have to provide a dedicated public contract; Modeling alpha.2/alpha.3 do not use one for their palette or properties.

Native scoping needs a recent browser that supports CSS `@scope` (Baseline March 2026). See the [MDN documentation](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@scope). Do not add a global fallback that would silently distort the package on an older browser. The recipe checks the shipped CSS in the local browser; a multi-engine matrix remains to be done before production.

This CSS boundary does not isolate JavaScript and changes no server right, durable contract or PostgreSQL/Redis data. Geometry defects that can be reproduced in the studio must not receive a host-side compensation.

## Publishing the fix and existing documents

The defect of initially hidden ports was reproduced in the studio without the host; the fix was merged in the Modeling package, then alpha.3 was published by its official workflow. The owner asked to continue after the private publication and then the integration were presented. Checks and branch protections remain mandatory. Consume only the official archive from the workflow, pinned by hash, after a successful publication; do not replace alpha.2 in place.

The v1 format, library versions, validation and transaction protocol do not change. The API keeps an explicit list of compatible document producers: alpha.2 and alpha.3 only. Check that the generated native corpus equals the official archive before enabling it. The snapshot response keeps the stored creation version; a new document uses alpha.3. The module registry announces the installed version. Unknown versions, different libraries and future schemas stay refused.

No general migration or relabelling of `modeling_documents`: keep the creation version, occurrences, endpoints, revisions, journal and receipts. HTTP checks cover reading, editing and catching up for both known producers, and the explicit refusal of an unknown version or library. Future compatibility will have to be decided and tested one version at a time; do not use an open semver range.
