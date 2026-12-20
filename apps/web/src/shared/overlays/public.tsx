/**
 * Accessible choice lists and menus (ADR 0050). With `shared/fields`, the only place
 * that imports the component library: it brings the roles, the arrow keys, Home and
 * End, typing to jump to an item, and the focus management. The popups around them
 * stay the native top-layer popovers of the host (`AnchoredPopover`,
 * `useAnchoredPropertyMenu`), so a menu inside a panel never ends up under it.
 */
import type { Key, KeyboardEvent, ReactNode } from "react";
import { ListBox, ListBoxItem, Menu, MenuItem } from "react-aria-components";

export type Choice = { id: string; textValue: string; content: ReactNode };

/**
 * A list of options where one is current, such as the organizations. Choosing an
 * option, the current one included, calls `onChoose`.
 */
export function OptionList({
  label,
  options,
  selectedId,
  onChoose,
}: {
  label: string;
  options: readonly Choice[];
  selectedId: string | null;
  onChoose: (id: string) => void;
}) {
  return (
    <ListBox
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={selectedId ? [selectedId] : []}
      autoFocus={selectedId ? true : "first"}
      shouldFocusWrap
    >
      {options.map((option) => (
        <ListBoxItem
          key={option.id}
          id={option.id}
          textValue={option.textValue}
          onPress={() => onChoose(option.id)}
        >
          {option.content}
        </ListBoxItem>
      ))}
    </ListBox>
  );
}

/**
 * The items of a small menu opened from a button, such as the RACI letter of a
 * responsibility. `selectedId` marks the current choice. Escape and a choice call
 * `onClose`, which puts the focus back on the button.
 */
export function ChoiceMenu({
  label,
  items,
  selectedId,
  onChoose,
  onClose,
}: {
  label: string;
  items: readonly Choice[];
  selectedId?: string | null | undefined;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      className="choice-menu"
      onKeyDownCapture={(event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "Tab") onClose();
      }}
    >
      <Menu
        aria-label={label}
        autoFocus={selectedId ? true : "first"}
        shouldFocusWrap
        {...(selectedId === undefined
          ? {}
          : {
              selectionMode: "single" as const,
              selectedKeys: selectedId ? [selectedId] : [],
            })}
        onAction={(key: Key) => {
          onChoose(String(key));
          onClose();
        }}
      >
        {items.map((item) => (
          <MenuItem key={item.id} id={item.id} textValue={item.textValue}>
            {item.content}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
