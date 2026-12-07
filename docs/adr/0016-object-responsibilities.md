# ADR 0016 — Business assignments on occurrences

Accepted on 11 October 2026.

Documents owns the assignments on Modeling occurrences, in PostgreSQL tables kept apart from the native format. Organization remains the owner of members and functions; its public exports provide their directory and labels. Foreign keys include the organization, RLS is forced and the runtime runs no DDL.

Replacing the direct list requires its revision per process. Writes take the existing exclusive organization lock, shared with version decisions and native commits: object deletion, assignment and capture stay atomic. No new event is invented in the native protocol. Readers refresh the selected panel periodically.

Versions capture the assignments with their labels and the matching business revision. Copies made before this increment carry an empty list; their native snapshot is unchanged. Inheritance is computed from the native containers and grants no privilege.

A shared, controlled Web component owns the user/function choice, the search and the historical compact presentation. Resource adapters own the API and the rights. The properties panel uses Modeling's public slot; badges on the canvas geometry will need a public slot from the package.

Addendum of 11 October: the lower matrix consumes a batch Documents read and projects inheritance on the host side onto the native document at the same revision. Storage and rights unchanged; no native notification added. The CSV export revalidates rights before download. See increment 20.
