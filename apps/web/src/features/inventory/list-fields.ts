import type { InventoryDefinition, InventoryFilter } from "@scalengi/contracts";
import type { MessageKey } from "../../shared/i18n/catalog.js";

export type FieldKind = "text" | "number" | "boolean" | "relation" | "date";
export interface ListField {
  key: string;
  label: string;
  kind: FieldKind;
  /** Target inventory of a relation. */
  target?: string | null | undefined;
  /** The attribute type behind the kind (dates and links show as such). */
  type?: InventoryDefinition["attributes"][number]["type"] | undefined;
  /** Options of a choice, filtered like relation targets. */
  options?: readonly { id: string; label: string }[] | undefined;
}
/** Types edited in place in the list and in bulk; the others open the object sheet. */
export const inlineTypes: readonly string[] = [
  "text",
  "long_text",
  "number",
  "boolean",
];
export const editableInline = (field: ListField) =>
  (field.kind === "text" ||
    field.kind === "number" ||
    field.kind === "boolean") &&
  (field.type === undefined || inlineTypes.includes(field.type));
export type FilterOp = InventoryFilter["op"];

/** Attributes, then the two date columns every object has. */
export function listFields(
  inventory: InventoryDefinition,
  t: (key: MessageKey) => string,
): ListField[] {
  return [
    ...inventory.attributes.map((a) => ({
      key: a.key,
      label: a.label,
      kind: (a.type === "long_text" || a.type === "url" || a.type === "date"
        ? "text"
        : a.type === "choice"
          ? "relation"
          : a.type) as FieldKind,
      target: a.type === "relation" ? a.relationInventoryId : undefined,
      type: a.type,
      options: a.type === "choice" ? a.options : undefined,
    })),
    { key: "updatedAt", label: t("inventory.list.updatedAt"), kind: "date" },
    { key: "createdAt", label: t("inventory.list.createdAt"), kind: "date" },
  ];
}

/** Operators the API accepts for each kind of field. */
export const operators: Record<FieldKind, FilterOp[]> = {
  text: ["contains", "equals", "empty", "not_empty"],
  number: ["eq", "lt", "gt", "between", "empty", "not_empty"],
  boolean: ["is", "empty", "not_empty"],
  relation: ["includes_any", "empty", "not_empty"],
  date: ["before", "after"],
};

export const sortable = (field: ListField) => field.kind !== "relation";
