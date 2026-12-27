# Rules: extensions

Read this before touching `services/core-api/rust/extension*.rs`, `apps/web/src/extensions` or anything an extension calls. Background: [the protocol](../domains/extension-protocol.md), [ADR 0030](../adr/0030-open-core-and-compiled-extensions.md), [ADR 0031](../adr/0031-distributed-extensions-and-bsl-license.md).

| Rule | Why | Checked by |
| --- | --- | --- |
| The Core knows the contract, never one extension: no name, table or special case. | The Core is published and must build and run alone. | `pnpm check:architecture`, the `--core-edition` recipe |
| An extension declares its routes; the Core checks session, CSRF, limits, membership and module before each call. The extension checks membership and rights again, under row-level security. | The signed context says who calls, not what they may do. | the gateway, review |
| An extension receives what one call needs, for one organization, and nothing more. | It is other code, sometimes from another publisher: its mistake must stay its own. | review |
| What it sends is bounded and validated like any outside input. | The same reason. | the gateway, review |
| The contract only grows: a new field is optional, and nothing is renamed or removed without a new version. | Installations upgrade the Core and their extensions at different times. | review |
| An extension that is absent, stopped or slow never prevents reading, editing or saving. | People must be able to work when an option breaks. | the tests of `infrastructure/extensions.rs` |
| An extension migration never changes a Core table. | The next Core upgrade would meet a schema it does not know. | review |

## Tests that go with it

For a change of contract: the Core without any extension, an extension written for the previous contract, an extension that does not answer, and one that asks for another organization's data. The last one is refused.

A change of contract needs an ADR in the same pull request.
