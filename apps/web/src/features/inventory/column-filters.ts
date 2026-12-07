import type { InventoryFilter } from "@scalengi/contracts";
import type {
  ColumnFilter,
  FilterKind,
  GridFilter,
} from "../../shared/data-table/DataTable.js";
import type { ListField } from "./list-fields.js";

/**
 * The filter menus of the grid's headers drive the server filters of an inventory
 *. A column filter is one inventory filter on its field: text contains,
 * number compared or in a range. Yes/no, relations and dates keep the filter bar.
 */
export function columnFilterKind(field: ListField): FilterKind | false {
  if (field.kind === "text") return "text";
  if (field.kind === "number") return "number";
  return false;
}

/** Bound standing for "no limit" in a `between` that encodes `>=` or `<=`. */
const unbounded = 1e15;

function gridFilter(filter: InventoryFilter): GridFilter | null {
  switch (filter.op) {
    case "contains":
      return { kind: "text", op: "contains", value: filter.value };
    case "eq":
      return { kind: "number", op: "equals", value: filter.value };
    case "lt":
      return { kind: "number", op: "lessThan", value: filter.value };
    case "gt":
      return { kind: "number", op: "greaterThan", value: filter.value };
    case "between": {
      const [low, high] = filter.value;
      if (high >= unbounded)
        return { kind: "number", op: "greaterThanOrEqual", value: low };
      if (low <= -unbounded)
        return { kind: "number", op: "lessThanOrEqual", value: high };
      return { kind: "number", op: "inRange", value: low, to: high };
    }
    default:
      return null;
  }
}

/** Filter a column's menu can show for an inventory filter, if any. */
function shownFilter(
  filter: InventoryFilter,
  fields: readonly ListField[],
): GridFilter | null {
  const field = fields.find((f) => f.key === filter.field);
  const kind = field ? columnFilterKind(field) : false;
  const shown = gridFilter(filter);
  return kind && shown?.kind === kind ? shown : null;
}

/** Column filters shown for the inventory filters: the first fitting one per field. */
export function toColumnFilters(
  filters: readonly InventoryFilter[],
  fields: readonly ListField[],
): ColumnFilter[] {
  const out: ColumnFilter[] = [];
  for (const filter of filters) {
    if (out.some((f) => f.id === filter.field)) continue;
    const shown = shownFilter(filter, fields);
    if (shown) out.push({ id: filter.field, filter: shown });
  }
  return out;
}

function inventoryFilter(
  field: ListField,
  filter: GridFilter,
): InventoryFilter | null {
  if (filter.kind === "text")
    return field.kind === "text" && filter.value
      ? { field: field.key, op: "contains", value: filter.value.slice(0, 200) }
      : null;
  if (field.kind !== "number") return null;
  switch (filter.op) {
    case "equals":
      return { field: field.key, op: "eq", value: filter.value };
    case "lessThan":
      return { field: field.key, op: "lt", value: filter.value };
    case "greaterThan":
      return { field: field.key, op: "gt", value: filter.value };
    case "greaterThanOrEqual":
      return {
        field: field.key,
        op: "between",
        value: [filter.value, unbounded],
      };
    case "lessThanOrEqual":
      return {
        field: field.key,
        op: "between",
        value: [-unbounded, filter.value],
      };
    case "inRange":
      return filter.to === undefined
        ? null
        : { field: field.key, op: "between", value: [filter.value, filter.to] };
  }
}

/**
 * Inventory filters after a change in the header menus: the column filters replace the
 * filters they showed, the others (relations, dates, other operators) stay.
 */
export function fromColumnFilters(
  filters: readonly InventoryFilter[],
  columns: readonly ColumnFilter[],
  fields: readonly ListField[],
): InventoryFilter[] {
  // Only the filter a column showed is replaced; a second one on the field stays.
  const replaced = new Set<InventoryFilter>();
  for (const { id } of toColumnFilters(filters, fields)) {
    const first = filters.find(
      (f) => f.field === id && shownFilter(f, fields) !== null,
    );
    if (first) replaced.add(first);
  }
  const kept = filters.filter((filter) => !replaced.has(filter));
  const added = columns
    .map((column) => {
      const field = fields.find((f) => f.key === column.id);
      return field && columnFilterKind(field)
        ? inventoryFilter(field, column.filter)
        : null;
    })
    .filter((f): f is InventoryFilter => f !== null);
  // The contract keeps at most ten filters.
  return [...kept, ...added].slice(0, 10);
}
