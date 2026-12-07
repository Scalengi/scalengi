import type { Catalog } from "@scalengi/contracts";

/**
 * ADR 0041: a catalogue level "create" or above covers every category; a
 * category right "edit" adds that category only. Entries without a category need the
 * catalogue level. The server checks the same rule on each creation.
 */
export function mayCreateIn(
  catalog: Pick<Catalog, "permission" | "creatableCategoryIds">,
  categoryId: string | null,
): boolean {
  return (
    catalog.permission !== "view" ||
    (categoryId !== null && catalog.creatableCategoryIds.includes(categoryId))
  );
}

/** Whether the person may create at least one entry in the catalogue. */
export function mayCreateSome(
  catalog: Pick<Catalog, "permission" | "creatableCategoryIds">,
): boolean {
  return (
    catalog.permission !== "view" || catalog.creatableCategoryIds.length > 0
  );
}
