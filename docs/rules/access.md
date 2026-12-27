# Rules: rights and organizations

Read this before changing a route, a query, a role, a permission, an export, a live session or a token. Background: [authorization](../domains/authorization.md), [ADR 0032](../adr/0032-access-roles-and-rights.md), [ADR 0039](../adr/0039-fine-grained-administration-rights.md).

| Rule | Why |
| --- | --- |
| The server checks the right for every read, search, export, live session and token. | A hidden button protects nothing: the route can be called directly. |
| The organization comes from the session, never from the body, the path or a header taken as is. | Anyone can write another organization's identifier in a request. |
| Refuse by default. A route names the right it needs, in the operation's ceiling and again in the use case. | A forgotten check must close the door, not open it. |
| A list filters by rights **before** the total and the `LIMIT`. | A total, an empty page or a cursor tells what the person may not see. |
| Something outside the organization answers like something that does not exist. | A different answer confirms that a guessed identifier is real. |
| An organization table has forced row-level security, with a policy for reading and for writing. | It is the second lock when a query forgets its filter. |
| Nobody grants a right they do not hold. | Otherwise managing members is enough to become administrator. |
| A write leaves an audit event, in the same transaction ([ADR 0047](../adr/0047-every-write-is-audited.md)). | After an incident, the log is the only account of who did what. |

## Tests that go with it

Each right is tested **accepted and refused**, in `services/core-api/tests/integration`:

1. a member who holds the right: the answer and the stored data are right;
2. a member of the same organization who does not: refused;
3. an owner of **another** organization, with the real identifier: refused;
4. after a refused write, read the data again with an authorized account: it did not change.

A test with only the administrator proves nothing about rights: they hold them all. `category-rights.test.ts` is a good model.

`role-matrix.test.ts` already tries every operation with every kind of account, with the smallest valid request. A new operation needs its line in `role-matrix.json`: the roles it is open to. It does not replace the cases above, which know what the operation is for.
