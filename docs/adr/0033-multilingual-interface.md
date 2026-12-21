# ADR 0033 — Multilingual interface

13 November 2026. Owner's request: make the application multilingual, with a choice of available languages in Settings → General. Start with French, English and Spanish, with a structure ready for more languages. V1 will be published openly: a missing translation must be detected before merging, not by a user.

## Decision

**In-house typed catalogs, with no dependency.** French (`apps/web/src/shared/i18n/messages/fr.ts`) is the source and defines the `Messages` type. Every other language is a `Messages` object: a missing, extra or misnamed key breaks `tsc`. Messages are strings with `{name}` parameters. Plurals use `Intl.PluralRules` (`{one, other}` and each language's own forms). Dates, numbers and lists go through the active language's `Intl` APIs. French is included in the initial bundle and serves as the fallback; every other language is a Vite chunk loaded on demand.

Alternative rejected for now: i18next and react-i18next. A well-known ecosystem, but two runtime dependencies, keys not checked at compile time without extra tooling, and a JSON format that loses typing. We can come back to it if a collaborative translation platform is adopted: the flat key → message format exports without loss.

**Supported languages.** `supportedLocales` in `@scalengi/contracts` (`fr`, `en`, `es`, and `de` since backlog item 41) is authoritative for the contract, Rust (generated JSON Schema) and Web. Adding a language means adding its catalog, adding it to `supportedLocales` and regenerating the protocol. No migration is needed: the database enforces consistency (default ∈ available, 1 to 32 languages), not the list. A new organization offers every shipped language, written by Core at its creation; an existing one keeps its own list until an administrator adds the new language.

**Organization setting.** Migration 025, additive: `organizations.available_locales text[]` (all shipped languages by default) and `organizations.default_locale` (`fr` by default), with SQL constraints. `PUT /api/v1/organization/languages` is reserved to owner/admin. The `organization.languages.updated` audit event is written, and Rust revalidates uniqueness and the default's membership, which JSON Schema cannot express. `GET /workspace` exposes `languages` for each of the member's organizations. The data of an existing organization does not change.

**Personal preference.** `preferences.locale` is `organization` (default) or a shipped language, in the existing preferences JSON. An older client that omits the field keeps the stored value, like `motion` and `showMinimap`.

**Resolution on the Web side.** The personal preference if it is one of the active organization's available languages, otherwise the organization's default language. Without an organization (sign-in, creating the first organization): the browser's language if shipped, otherwise French. `<html lang>` follows the active language. Changing language does not remount the application: the canvas, its camera and its selection are kept.

**Boundaries.**
- The server does not translate: it returns stable codes (`FORBIDDEN`, `MODULE_DISABLED`…) that the Web translates.
- Entered or seeded data (catalog names, preloaded metamodel) is not interface text and is not translated afterwards. Since 18 November 2026, an organization takes its creator's language when it is created, and the preloaded metamodel is seeded in the organization's default language (dictionaries `config/metamodels/enterprise-v4.<language>.json`, identifiers unchanged).
- The standalone packages (Modeling, Inventory, Views) own their texts; they will receive a `locale` prop published in their repository, with no override from the host (AGENTS.md).

**Texts of modules and extensions.** A text that the typed catalogs cannot hold (navigation or tab label, an extension's rights, an error message registered through `registerMessages`) is a `LocalizedText`: a string, or an object `{ fr, en, es… }` where French is mandatory and serves as the fallback. The shell resolves it in the interface language. Host contract v1 publishes `useLocalize()` and `useLocale()` so that an extension can translate its own screens with its own dictionaries; these are additions, and no existing export changes. The compiled Core modules and Telemetry provide the three languages, checked by tests.

## Consequences

- The first step lays the foundation and translates the shell, navigation, sign-in, account and settings. The host-side editor follows. Other areas stay in French until the later steps (and the packages after them), which gives a mixed English or Spanish interface during the transition. Acceptable for a development version, but blocking for V1.
- The rule "no text outside the catalog" is checked (18 November): the ESLint rule `scalengi/no-literal-ui-text` on JSX and read attributes, and a `--pseudo-browser` recipe that walks the interface in a pseudo-language and fails on any text left outside the catalog.
- A full PostgreSQL backup includes both columns; restore has no format to adapt.
- Rollback: going back to the previous client ignores `languages` and `locale` (additive fields). The columns can stay.
