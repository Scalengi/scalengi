import { statusLabels } from "../../shared/labels.js";

export type ProcessFilters = {
  catalogId?: string | undefined;
  status?: string | undefined;
  categoryId?: string | undefined;
  search?: string | undefined;
  page?: number | undefined;
  favorites?: boolean | undefined;
  mine?: boolean | undefined;
  modified?: boolean | undefined;
  /** Versions waiting for the reader's decision. */
  pending?: boolean | undefined;
  /** A catalog read by its levels only, without the category groups. */
  hideCategories?: boolean | undefined;
  /** Record of a catalogue entry, shown in place of the list. */
  entry?: string | undefined;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function processFiltersFromHash(hash: string): ProcessFilters | null {
  if (!/^#processes(?:\?|$)/.test(hash)) return null;
  const params = new URLSearchParams(hash.split("?")[1]);
  const page = Number(params.get("page") ?? 1);
  const status = params.get("status") ?? "";
  return {
    catalogId: params.get("catalogId") || undefined,
    status: Object.hasOwn(statusLabels, status) ? status : undefined,
    categoryId: params.get("categoryId") || undefined,
    search: (params.get("search") ?? "").slice(0, 120),
    page: Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
    favorites: params.get("favorites") === "true",
    mine: params.get("mine") === "true",
    modified: params.get("modified") === "true",
    pending: params.get("pending") === "true",
    hideCategories: params.get("categories") === "hidden",
    entry: uuid.test(params.get("entry") ?? "")
      ? params.get("entry")!
      : undefined,
  };
}

export function processHash(filters: ProcessFilters): string {
  const params = new URLSearchParams();
  for (const key of ["catalogId", "status", "categoryId", "search"] as const)
    if (filters[key]) params.set(key, filters[key]!);
  for (const key of ["favorites", "mine", "modified", "pending"] as const)
    if (filters[key]) params.set(key, "true");
  if (filters.hideCategories) params.set("categories", "hidden");
  if (filters.page && filters.page > 1)
    params.set("page", String(filters.page));
  if (filters.entry) params.set("entry", filters.entry);
  return `#processes${params.size ? `?${params}` : ""}`;
}

/**
 * A diagram opens for reading; `edit` opens it ready to draw, for a diagram the person
 * has just created (the editor still falls back to reading without the right).
 */
export function modelingHref(
  id: string,
  returnTo: string,
  options: { edit?: boolean } = {},
): string {
  const params = new URLSearchParams({ returnTo });
  if (options.edit) params.set("mode", "edit");
  return `#modeling/${id}?${params}`;
}

/** Record of a catalogue entry (the page of an entry without a diagram). */
export function entryHref(catalogId: string, id: string): string {
  return processHash({ catalogId, entry: id });
}

/** Record of an entry opened from a list, which it returns to. */
export function entryFrom(returnTo: string, id: string): string {
  return processHash({ ...processFiltersFromHash(returnTo), entry: id });
}
