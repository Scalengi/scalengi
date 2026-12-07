# ADR 0040 — Typed fields and attribute groups in inventories

5 December 2026. Status: accepted, requested by the owner.

## Context

An inventory object's record showed every attribute as raw text: native drop-downs for yes/no and for relations (multiple selection with the keyboard), no date, no link, no choice list. The metamodel knew only five types (text, long text, number, yes/no, relation) and listed all attributes one after the other. The owner asks for real fields per type, collapsible attribute groups, and a "Save" button that appears only when there are changes. They prefer proven libraries to home-made controls (as with the grid).

## Decision

**Field library: React Aria Components 1.22.1** (Adobe, Apache-2.0 license), with `react-aria` 3.53.1 and `@internationalized/date` 3.12.4 at the versions it pins. **Unstyled**, accessible components (ARIA roles, keyboard, screen readers, segmented date entry per language, localized calendar, single and multiple choice lists, asynchronous search, collapsible sections). Compatible with React 19, released regularly, with no imposed theme: styling comes from our tokens in `shared/fields/style.css`, under the host's scope (ADR 0012).

Rejected: a full component library that restyles the whole application (contrary to the reference interface); primitives without a date or a searchable choice list (they would have had to be completed by hand); a forms library alone, which manages state but not the controls.

**Wrapper.** Only `apps/web/src/shared/fields/` imports the library (`TextField`, `UrlField`, `NumberField`, `DateField`, `SwitchField`, `ChoiceField`, `ObjectPickerField`, `FieldSection`, `FieldsProvider`). A test (`inventory-attributes.test.tsx`) refuses any other import; `config/import-boundaries.json` allows the three packages in the Web application. `FieldsProvider` provides the user's language and opens lists and the calendar in `#root`, therefore inside the host's style scope. No new window: lists and the calendar open under their field.

**Attribute types.** Three types are added: `date` (value `YYYY-MM-DD`, calendar day checked by the Core), `url` (an `http://` or `https://` address, 2,000 characters at most; any other scheme is refused) and `choice` (ordered `{id, label}` options, 1 to 100, single or multiple choice; the value is the option's stable identifier, a string or a list without duplicates). Removing an option still in use is an incompatible change, refused like the others. In lists, `date` and `url` filter and sort like text, `choice` filters like a relation (`includes_any`) and does not sort; full-text search ignores option identifiers. These three types are not edited in place in the grid or in bulk: they are edited in the record.

**Attribute groups.** Migration 052: column `inventory_definitions.attribute_groups` (JSON list of `{id, label}` in display order, 20 at most). An attribute points to its group through `groupId` in the existing `attributes` list. The Core refuses an unknown `groupId`, two groups with the same identifier or an empty name. A repository file without groups stays valid (optional field); the export carries the groups. The record, the type panel in the metamodel and the diagram's read-only record show the same sections, empty groups omitted, attributes without a group last under "Other attributes"; with no group at all, nothing changes. Types fed by OData keep their attributes read-only: they are not given a group.

**Saving.** The "Cancel / Save" bar appears only when there are changes (always for a new object) and stays stuck to the bottom of the panel. "Cancel" restores the saved values; the cross in the header closes the record. An empty value and a missing value are equal. `ObjectForm` exposes `onDirtyChange(dirty)` and the `data-dirty` attribute: the shared navigation guard will plug into it at integration; no competing guard is created here.

## Consequences

- The library's code is loaded with the inventory screens and the diagram panel, not at startup: a separate chunk of 433 KB minified, 131 KB compressed. It contains the texts of 34 languages; the official plug-in that keeps only three (`@react-aria/optimize-locales-plugin`) could shrink it, and is not added here (extra build dependencies).
- The library injects a `touch-action` rule in a `<style>` element that the CSP (`style-src 'self'`) blocks; the rule is repeated in our style sheet, and the browser only reports the block in the console.
- Contracts, OpenAPI and the embedded protocol regenerated; `THIRD-PARTY-NOTICES.md` regenerated (Apache-2.0).
- To add an attribute type: contract (`inventoryAttributeTypes`), Rust validation (`validate_values`, `list_query::kind`), a field in `shared/fields`, display (`ValueView`, `CellValue`, diagram panel) and fr/en/es labels.
