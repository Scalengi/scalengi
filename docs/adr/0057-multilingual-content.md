# ADR 0057 — Names and texts in several languages

- **Status**: accepted
- **Date**: 2026-12-22

## Context

The interface exists in several languages ([ADR 0033](0033-multilingual-interface.md)), but what people enter has one text. An organization that works in two languages writes "Achats / Purchasing" in a name, or keeps two copies of a diagram that drift apart.

## Decision

- **An option of the organization, off by default.** It names a *reference* language, the one of the texts already entered, and the *translation* languages. Whoever holds `org.settings` changes it. Turning it off, or removing a language, hides its translations and keeps them.
- **The reference stays where it was.** Names, descriptions and object values keep their columns. The other languages sit beside them in one `translations` column of `processes` and `inventory_objects` (migration 022), by language then by field. A client that knows nothing of the option reads and writes exactly as before, and an update that does not mention translations leaves them.
- **What is translated**: the name and description of a diagram or catalog entry, and the `text` and `long_text` attributes of an inventory object. An attribute that stops being a text loses its translations.
- **The request says the language**, in `X-Scalengi-Content-Language`. Without it, or with a language not offered, the answer is the reference. For a diagram, the server replaces the name and description, and gives the entered ones in `reference`. For an object, `values` always are the reference and `translations` come beside, so a client cannot save a translation over the reference by mistake. Sorting, filters and the labels of links follow the language asked for.
- **A search looks in every offered language**, whatever the one asked for.
- **A missing translation shows the reference**, marked with its language code. Nothing is hidden or left blank.
- **Rights and versions are those of the text itself.** Whoever may edit a diagram or an object translates it. Under an approval workflow, viewers read the translations of the version in force, and search only finds those; a version freezes its translations, and restoring it brings them back.

## Alternatives

- **A row per language in a translation table**: another table to protect by row-level security and one join per list, for texts always read with their owner.
- **Translating automatically**: it sends content to an outside service. It can be added later on top of this storage.

## Limits

- The texts inside a diagram, the names of catalogs, categories, types and attributes, the public page of a shared diagram and the OData feeds stay in the reference language.
- Setting a field on several objects at once from a list writes the reference.
- Nothing says that a translation is older than its reference.
