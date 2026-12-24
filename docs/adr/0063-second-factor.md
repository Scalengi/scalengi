# ADR 0063 — Second factor for accounts with a password

22 December 2026 — accepted, second part of backlog item #69, and #87.

## Context

An organization with single sign-on has the second factor of its provider. An account with a password had nothing but the password: once stolen, it opened Scalengi. Small installations without a provider, and the local administrator kept for emergencies, are concerned.

## Decision

- **Time-based codes** (RFC 6238, SHA-1, six digits, 30 seconds), which every authenticator application reads. A code is accepted one step early or late, and only once.
- **Password first.** The sign-in says that a code is expected only when the password is right, so it reveals nothing about an account. Nothing counts as a success before the code: no session, no success in the log, no reset of the progressive delays.
- **Ten recovery codes**, shown once, single-use, of 80 random bits. Only their SHA-256 fingerprints are stored: such a code cannot be guessed, a slow hash would add nothing.
- **Confirmed before use.** The secret is active once a first code proves that the application has it. Changing device, renewing the recovery codes and turning the second factor off ask for the password and a code again.
- **Wrong codes** are counted per account, apart from wrong passwords. Every fifth one in a row blocks the codes for 15 minutes, then twice as long, up to a day. Recovery codes still work meanwhile: someone who knows the password cannot lock the owner out.
- **Secrets encrypted** with AES-256-GCM, bound to their account, under a key given to the identity service and absent from the database. Without the key, enrolment is unavailable and the rest works as before: nobody is asked to set one up, even when it is required, and the service says so in its log at start.
- **Off by default**, then required of the instance administrators or of every account with a password. The administrator who requires it of themself has their own first. The requirement applies to open sessions: every request but the enrolment is refused until it is done, by the server.
- **An administrator resets** the second factor of someone else, never their own, which closes the sessions of that account.
- **Single sign-on is exempt.** Its provider decides; Scalengi does not read what the provider says about it (`amr`). An account that becomes reserved to single sign-on loses its second factor.
- **Recorded in the security log**: turned on, off, reset, refused codes, recovery codes used and renewed, requirement changed.

The QR code is drawn by the identity service with `qrcodegen` (MIT, no dependency). The secret goes to no other service. AES and HMAC come from AWS-LC, already used for single sign-on (ADR 0013).

## Consequences

- One more key to back up. With the root `compose.yml` it is generated, also during an upgrade.
- Losing the key does not lock anyone out: recovery codes work, and an administrator can reset.
- Personal access tokens and data feed tokens carry no second factor: those that exist keep working when it becomes required. Revoke the ones that should not.
- Out of scope: passkeys, codes by message or e-mail, trusted devices.

## Alternatives set aside

- **Required by default for administrators of new installations.** It would make the first sign-in of a trial depend on a phone. The setting takes one click.
- **Encrypting with the connector key.** It belongs to the Core; the identity service would share a secret with it.
