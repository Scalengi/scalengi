# ADR 0037 — Checking for new releases

3 December 2026. Status: accepted, requested by the owner.

## Context

Scalengi is self-hosted. The owner wants an instance's administrators to know when a new release is published, so they can update. Until now the Core called no external service: identity, extensions and Redis are dependencies of the installation itself. This check is therefore the first outbound network dependency to the Internet.

## Decision

The Core compares its build version (`CARGO_PKG_VERSION`, aligned with `VERSION`) with the latest release published in the public repository, through an anonymous GET on the releases API: `GET {SCALENGI_UPDATE_API_URL}/repos/{SCALENGI_UPDATE_REPOSITORY}/releases/latest`. That response excludes drafts and pre-releases; the Core also refuses a pre-release or unreadable tag.

- **No instance data is sent.** No installed version, origin, identifier, cookie or token. The `User-Agent` header is `Scalengi`, without a version. Only the tag and the release notes address are read from the response.
- **Can be turned off.** `SCALENGI_UPDATE_CHECK=false` stops every call (offline instance or network policy). The check is on by default, except under `NODE_ENV=test`.
- **Configurable.** `SCALENGI_UPDATE_REPOSITORY` (`owner/name`, default `Scalengi/scalengi`, the organization's public repository), `SCALENGI_UPDATE_API_URL` (origin, default `https://api.github.com`, HTTPS required in production), `SCALENGI_UPDATE_CHECK_HOURS` (1 to 168, default 12), `SCALENGI_UPDATE_GUIDE_URL` (upgrade procedure, defaulting to the repository's upgrade guide). An invalid value prevents startup, like the other settings.
- **Bounded.** A 10 s timeout (4 s to connect), a response of 1 MB at most, at most three redirects and only to the same HTTPS origin (renamed or transferred repository). An error is logged without detail and retried at the next interval; it never stops the server. The existing HTTP client (`reqwest`) is reused, with no new crate.
- **Result.** When the release is newer than the build, the Core publishes an instance notification `release.available` (title, link to the notes, upgrade procedure). The notification is idempotent per version: several Core instances or several checks write only one. The last response is kept in memory for the state shown in the settings.

## Notifications and rights

Migration 044: `notifications` (instance or organization, type, subject, title, link, data, required permission) and `notification_reads` (read state per account). RLS policies show a notification only to members whose access role grants its permission in the open organization; system administrators see them all. Writing an instance notification is declared through `app.delivery='notifications'`, like the delivery of extension events; no request can write a notification.

The new permission `updates.read` ("See available updates") is implicit for administrators and can be enabled on any other role; no default role receives it. A release notification disappears as soon as the instance is updated, and only the most recent available release is shown.

## Consequences

A default instance contacts the releases API every 12 hours. Operators who filter outbound traffic must allow the API host or turn the check off. As long as the public repository has no release, the 404 response is treated as "no known release". The notification centre can host other types (with their own permission and data) without a schema change.
