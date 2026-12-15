# ADR 0045 — External links on diagram elements

14 December 2026. Completes [ADR 0017](0017-restore-and-process-links.md).

## Context

An element links to another diagram or to an inventory object. A reader who performs a step also needs documents kept elsewhere: a work instruction, a form, a page of a business tool.

## Decision

- An external link is a third kind of element link, `external`, in the same table and the same API list as the others. It holds a label and an address; `target_id` identifies the link itself, since it names nothing in Scalengi. One list keeps one revision, one conflict rule, and the same path through drafts, versions, comparison and restoration.
- Only HTTP and HTTPS addresses with a host and without credentials are accepted. The contract, the server and a database constraint check it, and the page checks it again before it makes a link of it.
- An element holds at most 10 external links, within its 32 links.
- The links follow the rights of the diagram: whoever reads the element reads them, and whoever edits the diagram changes them. Readers see those of the published version.
- The canvas badge always opens the list, even for a single link: leaving Scalengi is a deliberate click. The page opens in a new tab with `noopener noreferrer`.
- Public links and exports do not carry them: an internal address may reveal how the organization works.

## Consequences

- Migration 011 adds the two columns and widens the constraints. Existing links and frozen copies do not change.
- Scalengi never fetches the address: it does not check that the page exists, and the server makes no outgoing request.
- A client that reads the list must accept the new `external` kind.
