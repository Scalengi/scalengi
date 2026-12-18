# ADR 0050 — Accessible menus and choice lists

18 December 2026. Status: accepted. Extends ADR 0040.

## Context

The code audit of 6 December (M-01) found menus and choice lists written by hand: the organization list handled its arrow keys itself, and the RACI letter menu and the link scope menu were plain buttons in a popup, without a menu role, arrow keys or typing to jump. React Aria Components is already a dependency (ADR 0040), kept to the inventory fields.

## Decision

**A second wrapper, `apps/web/src/shared/overlays/`.** With `shared/fields`, it is the only place allowed to import `react-aria-components`; the boundary test in `inventory-attributes.test.tsx` lists both. It exposes two components:

- `OptionList`: a list where one option is current (`listbox` and `option` roles, `aria-selected`, arrow keys, Home and End, typing to jump, focus on the current option). Used by the organization switcher.
- `ChoiceMenu`: the items of a small menu opened from a button (`menu` and `menuitemradio` roles, `aria-checked` on the current choice, arrow keys, typing to jump, Escape and Tab close it and give the focus back to the button). Used by the RACI letter and by the catalog or inventory scope of a link.

**The popups stay native.** `AnchoredPopover` and `useAnchoredPropertyMenu` keep the browser's top-layer popover: a menu opened inside a panel or another popover is never drawn under it, light dismiss comes from the browser, and the library's portal and scroll lock are not needed. `Modal` stays a native modal `<dialog>`, which already has its role, focus trap and Escape.

**Not changed here.** `TooltipButton` keeps its own tooltip: the library shows no tooltip on a disabled button, and Scalengi explains why an action is disabled in that tooltip. The account window keeps its anchored non-modal dialog.

## Consequences

- The shell's bundle does not grow: the organization list loads the library when it first opens (about 120 KB shared with the inventory fields), and the two menus belong to the editor's chunks. Measured on the build of 18 December: `App` 237.7 KB before and after.
- Menu items are `div` elements with a role, not buttons: their styles target `[role^="menuitem"]` and `[aria-checked="true"]`, list options `[role="option"]` and `[data-focus-visible]`.
- The library injects a `touch-action` rule in an inline `<style>` that the CSP refuses (ADR 0040). `index.html` now holds an element with that style's id, so the library no longer tries, and the rule lives in the host stylesheet (`styles/components.css`): no console error left.
- A new menu or choice list goes through `shared/overlays`; a new library primitive needs this ADR or a new one updated.
