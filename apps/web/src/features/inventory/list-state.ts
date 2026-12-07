import {
  inventoryListSettingsSchema,
  type InventoryDefinition,
  type InventoryListSettings,
} from "@scalengi/contracts";

/**
 * State of an inventory list. The URL describes it, so that a shared link
 * reopens the same list.
 */
export type ListState = InventoryListSettings & {
  search: string;
  /** Saved list view the state started from. */
  viewId?: string | undefined;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Settings validated by the API contract; search and view checked here. */
export function readListState(value: unknown): ListState {
  const { search, viewId, ...settings } =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    ...inventoryListSettingsSchema.parse(settings),
    search: typeof search === "string" ? search.slice(0, 120) : "",
    ...(typeof viewId === "string" && uuid.test(viewId) ? { viewId } : {}),
  };
}

export const emptyListState = (): ListState => readListState({});

/** The settings stored by a saved list view. */
export const settingsOf = (state: ListState): InventoryListSettings => ({
  filters: state.filters,
  match: state.match,
  sort: state.sort,
  columns: state.columns,
});

const encode = (value: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(value)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const decode = (value: string) =>
  new TextDecoder().decode(
    Uint8Array.from(
      atob(value.replaceAll("-", "+").replaceAll("_", "/")),
      (c) => c.charCodeAt(0),
    ),
  );

/** `#inventory/<id>[/<objectId>][?l=<state>]`, with the default state left out. */
export function inventoryHash(
  inventoryId: string,
  objectId: string | undefined,
  state: ListState,
): string {
  const path = `#inventory/${inventoryId}${objectId ? `/${objectId}` : ""}`;
  const compact = JSON.stringify(state);
  return compact === JSON.stringify(emptyListState())
    ? path
    : `${path}?l=${encode(compact)}`;
}

/** Route parts of the page hash; an unreadable state falls back to the default. */
export function parseInventoryHash(hash: string): {
  inventoryId?: string;
  objectId?: string;
  state: ListState;
} {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?");
  const [, inventoryId, objectId] = path.split("/");
  let state = emptyListState();
  const encoded = new URLSearchParams(query).get("l");
  if (encoded)
    try {
      state = readListState(JSON.parse(decode(encoded)) as unknown);
    } catch {
      state = emptyListState();
    }
  return {
    ...(inventoryId ? { inventoryId } : {}),
    ...(objectId ? { objectId } : {}),
    state,
  };
}

/** Columns shown when the list has none chosen: the first three after the title. */
export function visibleColumns(
  inventory: InventoryDefinition,
  state: ListState,
): string[] {
  const keys = new Set([
    ...inventory.attributes.map((a) => a.key),
    "updatedAt",
    "createdAt",
  ]);
  const chosen = state.columns.filter((key) => keys.has(key));
  if (chosen.length) return chosen;
  const title = titleAttribute(inventory);
  return inventory.attributes
    .filter((a) => a.key !== title?.key)
    .slice(0, 3)
    .map((a) => a.key);
}

export function titleAttribute(inventory: InventoryDefinition) {
  return (
    inventory.attributes.find((a) => a.key === "title") ??
    inventory.attributes[0]
  );
}
