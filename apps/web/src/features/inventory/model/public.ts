import { parse, stringify } from "yaml";
import type { InventoryDefinition, InventoryObject } from "@scalengi/contracts";

/** Inventory model shared with other domains; formerly a separate inventory package (ADR 0034). */
export type InventoryAttribute = InventoryDefinition["attributes"][number];
export type InventoryValue = InventoryObject["values"][string];

export const MAX_IMPORT_BYTES = 5_000_000;

function createId(prefix: string): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function slugifyKey(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      // A key starts with a letter.
      .replace(/^[_0-9]+|_+$/g, "")
      .slice(0, 48) || "attribut"
  );
}

export function uniqueAttributeKey(
  label: string,
  attributes: readonly InventoryAttribute[],
  currentId?: string,
  reserved: readonly string[] = [],
): string {
  const base = slugifyKey(label);
  const used = new Set([
    ...reserved,
    ...attributes
      .filter((attribute) => attribute.id !== currentId)
      .map((attribute) => attribute.key),
  ]);
  if (!used.has(base)) return base;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base}_${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}_${createId("attribute").slice(0, 8)}`;
}

export function createAttribute(
  label = "Titre",
  type: InventoryAttribute["type"] = "text",
  attributes: readonly InventoryAttribute[] = [],
): InventoryAttribute {
  const isTitle =
    label === "Titre" &&
    !attributes.some((attribute) => attribute.key === "title");
  return {
    id: createId("attribute"),
    key: isTitle ? "title" : uniqueAttributeKey(label, attributes),
    label,
    type,
    required: label === "Titre",
  };
}

export function createInventory(name = "Nouvel inventaire") {
  const timestamp = new Date().toISOString();
  return {
    id: createId("inventory"),
    name,
    description: "",
    icon: "boxes",
    color: "#2563eb",
    attributes: [createAttribute()],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/** One section of attributes, a named group or the default section (null id). */
export type AttributeSection = {
  id: string | null;
  label: string | null;
  attributes: InventoryAttribute[];
};

/**
 * Attributes by group, in the groups' order, then the attributes without a known group
 * in a default section. Empty groups are left out; the default section comes first when
 * the type has no group at all (it is then the only section).
 */
export function groupAttributes(
  inventory: Pick<InventoryDefinition, "attributes" | "attributeGroups">,
  attributes: readonly InventoryAttribute[] = inventory.attributes,
): AttributeSection[] {
  const groups = inventory.attributeGroups ?? [];
  const known = new Set(groups.map((group) => group.id));
  const sections: AttributeSection[] = groups.map((group) => ({
    id: group.id,
    label: group.label,
    attributes: attributes.filter((a) => a.groupId === group.id),
  }));
  const rest = attributes.filter((a) => !a.groupId || !known.has(a.groupId));
  if (rest.length) sections.push({ id: null, label: null, attributes: rest });
  return sections.filter((section) => section.attributes.length > 0);
}

/** Labels of the options a choice value holds, in the options' order. */
export function choiceLabels(
  attribute: InventoryAttribute,
  value: InventoryValue | undefined,
): string[] {
  const ids = Array.isArray(value)
    ? value
    : typeof value === "string" && value
      ? [value]
      : [];
  return (attribute.options ?? [])
    .filter((option) => ids.includes(option.id))
    .map((option) => option.label);
}

/** A stored value that holds nothing: absent, null, empty text or empty list. */
export function isEmptyValue(value: InventoryValue | undefined): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Same content, an empty value being equal to an absent one. */
export function sameValues(
  left: Readonly<Record<string, InventoryValue>>,
  right: Readonly<Record<string, InventoryValue>>,
): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    const a = left[key];
    const b = right[key];
    if (isEmptyValue(a) && isEmptyValue(b)) continue;
    if (JSON.stringify(a) !== JSON.stringify(b)) return false;
  }
  return true;
}

/** A `YYYY-MM-DD` value in the reader's language, or the raw text if invalid. */
export function formatDateValue(value: string, locale: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(date);
}

/** Only web addresses become links; anything else stays plain text. */
export function isWebAddress(value: string): boolean {
  return /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value);
}

/** Title attribute value, else the first attribute, else the identifier. */
export function getItemTitle(
  item: Pick<InventoryObject, "id" | "values">,
  inventory: Pick<InventoryDefinition, "attributes">,
): string {
  const title =
    inventory.attributes.find((attribute) => attribute.key === "title") ??
    inventory.attributes[0];
  const value = title ? item.values[title.key] : undefined;
  if (title?.type === "choice") {
    const labels = choiceLabels(title, value);
    if (labels.length) return labels.join(", ");
  }
  return typeof value === "string" && value.trim()
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : item.id;
}

export function repositoryToYaml(repository: unknown): string {
  return stringify(repository, { lineWidth: 120 });
}

/** Parsing only: the API validates every field of an import. */
export function parseRepositoryText(content: string): unknown {
  if (new TextEncoder().encode(content).byteLength > MAX_IMPORT_BYTES)
    throw new Error("File larger than the import limit");
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return parse(content) as unknown;
  }
}
export { useGroupLabel } from "./use-group-label.js";
