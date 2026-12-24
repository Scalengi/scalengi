import type { ReactNode } from "react";
import {
  AG_GRID_LOCALE_DE,
  AG_GRID_LOCALE_EN,
  AG_GRID_LOCALE_ES,
  AG_GRID_LOCALE_FR,
} from "@ag-grid-community/locale";
import type {
  ColDef,
  FilterModel,
  ICellRendererParams,
  SortModelItem,
} from "ag-grid-community";
import { pseudoMessages } from "../i18n/pseudo.js";

/**
 * Translation of the host's column definitions into the ready-made grid
 * (AG Grid Community, MIT). Pure functions, without React state, so the tests read them
 * directly. List pages only describe columns; the grid sorts, filters and pages.
 */

/** Value a column gives for a row. A list of strings is a multi-valued cell. */
export type ListValue =
  string | number | boolean | Date | null | undefined | readonly string[];

/** Filter of a column, in its header menu. `select` filters the shown labels as text. */
export type FilterKind = "text" | "number" | "select" | "boolean" | "date";

/** Column of a host list. Same shape as, so pages keep their columns. */
export interface ColumnDef<T> {
  /** Stable id: required without `accessorKey`. */
  id?: string;
  accessorKey?: keyof T & string;
  /** Value sorted and filtered; a column without accessor neither sorts nor filters. */
  accessorFn?: (row: T) => unknown;
  /** Header text, or a node for a column without a visible title (actions). */
  header: string | (() => ReactNode);
  /** Content of a cell; the accessor's value as text otherwise. */
  cell?: (context: { row: { original: T } }) => ReactNode;
  /** Width in pixels: the column grows from it to fill the list. */
  size?: number;
  enableSorting?: boolean;
  meta?: {
    /** Filter control of the column; inferred from its values, `false` for none. */
    filter?: FilterKind | false;
    /** Shown text of a raw value (a status code, an id): sorted and filtered. */
    label?: (value: string) => string;
    /** Name of the column for assistive technologies, when its header is not text. */
    title?: string;
  };
}

export interface SortKey {
  id: string;
  desc: boolean;
}
export type SortingState = SortKey[];
export type RowSelectionState = Record<string, boolean>;

/** Operators a list filtering on its server understands. */
export type TextOperator = "contains";
export type NumberOperator =
  | "equals"
  | "lessThan"
  | "greaterThan"
  | "lessThanOrEqual"
  | "greaterThanOrEqual"
  | "inRange";
export type GridFilter =
  | { kind: "text"; op: TextOperator; value: string }
  | { kind: "number"; op: NumberOperator; value: number; to?: number };
/** Filter of one column, applied by the server of the list. */
export interface ColumnFilter {
  id: string;
  filter: GridFilter;
}
export type ColumnFiltersState = ColumnFilter[];

const textOperators: readonly TextOperator[] = ["contains"];
const numberOperators: readonly NumberOperator[] = [
  "equals",
  "lessThan",
  "greaterThan",
  "lessThanOrEqual",
  "greaterThanOrEqual",
  "inRange",
];

const isoDate = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function isEmptyValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "") ||
    (typeof value === "number" && Number.isNaN(value)) ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Kind of filter suited to the values of a column: the first non-empty one decides. */
export function inferKind(values: Iterable<unknown>): FilterKind {
  for (const value of values) {
    if (isEmptyValue(value)) continue;
    if (typeof value === "boolean") return "boolean";
    if (typeof value === "number") return "number";
    if (Array.isArray(value)) return "select";
    if (value instanceof Date) return "date";
    if (typeof value === "string" && isoDate.test(value)) return "date";
    return "text";
  }
  return "text";
}

/** Same rules as the global search: case and accents ignored. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Id of a column definition. */
export function columnId<T>(column: ColumnDef<T>): string {
  return column.id ?? column.accessorKey ?? "";
}

function hasAccessor<T>(column: ColumnDef<T>): boolean {
  return Boolean(column.accessorFn ?? column.accessorKey);
}

/** Value of a column's accessor for a row; nothing for a display-only column. */
export function rawValue<T>(column: ColumnDef<T>, row: T): unknown {
  if (column.accessorFn) return column.accessorFn(row);
  return column.accessorKey ? row[column.accessorKey] : undefined;
}

/** Filter kind of each column: declared, or inferred from the loaded rows. */
export function columnKinds<T>(
  columns: readonly ColumnDef<T>[],
  rows: readonly T[],
): Map<string, FilterKind | false> {
  return new Map(
    columns.map((column) => {
      const declared = column.meta?.filter;
      const kind: FilterKind | false = !hasAccessor(column)
        ? false
        : declared !== undefined
          ? declared
          : inferKind(rows.map((row) => rawValue(column, row)));
      return [columnId(column), kind];
    }),
  );
}

/** Value the grid sorts and filters: what the user reads in the cell. */
export function gridValue<T>(
  column: ColumnDef<T>,
  row: T,
  kind: FilterKind | false,
  words: { yes: string; no: string },
): string | number | Date | null {
  const raw = rawValue(column, row);
  if (isEmptyValue(raw)) return null;
  const label = column.meta?.label;
  if (Array.isArray(raw))
    return (raw as unknown[])
      .map((v) => (label ? label(String(v)) : String(v)))
      .join(", ");
  if (typeof raw === "boolean") return raw ? words.yes : words.no;
  if (typeof raw === "number") return raw;
  if (raw instanceof Date) return raw;
  const text = String(raw);
  if (kind === "date") {
    const time = Date.parse(text);
    return Number.isNaN(time) ? null : new Date(time);
  }
  return label ? label(text) : text;
}

const filterNames: Record<FilterKind, string> = {
  text: "agTextColumnFilter",
  select: "agTextColumnFilter",
  boolean: "agTextColumnFilter",
  number: "agNumberColumnFilter",
  date: "agDateColumnFilter",
};

/**
 * Columns of the grid. On the client the grid reads the shown values and each row takes
 * the height of its content (two lines: a name and an email); a list served page by
 * page keeps fixed rows and only offers the operators its server applies, one
 * condition per column.
 */
export function gridColumns<T>(
  columns: readonly ColumnDef<T>[],
  kinds: Map<string, FilterKind | false>,
  options: { server: boolean; words: { yes: string; no: string } },
): ColDef<T>[] {
  return columns.map((column, index) => {
    const id = columnId(column);
    const kind = kinds.get(id) ?? false;
    const size = column.size ?? 150;
    const sortable = hasAccessor(column) && column.enableSorting !== false;
    const header = column.header;
    const cell = column.cell;
    const def: ColDef<T> = {
      colId: id,
      headerName:
        typeof header === "string" ? header : (column.meta?.title ?? ""),
      minWidth: Math.max(56, Math.round(size * 0.6)),
      sortable,
      autoHeight: !options.server,
      // The first column stays visible while scrolling sideways; the others share
      // the remaining width in proportion to their size.
      ...(index === 0
        ? { pinned: "left" as const, width: size }
        : { flex: size }),
      valueGetter: (params) =>
        params.data === undefined
          ? null
          : gridValue(column, params.data, kind, options.words),
      cellRenderer: (params: ICellRendererParams<T>) =>
        params.data === undefined
          ? null
          : cell
            ? cell({ row: { original: params.data } })
            : (params.valueFormatted ?? displayValue(params.value)),
    };
    // A drawn cell reads the whole row (a fold state, a count), not only its value:
    // it is drawn again whenever its row changes.
    if (cell && !options.server) def.equals = () => false;
    if (typeof header === "function") {
      def.headerComponent = header;
      if (column.meta?.title) def.headerTooltip = column.meta.title;
    }
    if (kind) {
      def.filter = filterNames[kind];
      def.filterParams = options.server
        ? {
            filterOptions: kind === "number" ? numberOperators : textOperators,
            maxNumConditions: 1,
            buttons: ["reset"],
          }
        : {
            buttons: ["reset"],
            ...(kind === "number" || kind === "date"
              ? {}
              : {
                  textFormatter: (value: string | null) =>
                    value === null ? null : normalizeText(value),
                }),
          };
    } else def.filter = false;
    return def;
  });
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toLocaleDateString();
  return String(value);
}

/** Sort of the list from the grid's sort model, in priority order. */
export function fromSortModel(model: readonly SortModelItem[]): SortingState {
  return model.map((item) => ({ id: item.colId, desc: item.sort === "desc" }));
}

/** Filters the server understands, from the grid's filter model. */
export function fromFilterModel(model: FilterModel | null): ColumnFiltersState {
  const out: ColumnFilter[] = [];
  for (const [id, entry] of Object.entries(model ?? {})) {
    const item = entry as {
      filterType?: string;
      type?: string;
      filter?: unknown;
      filterTo?: unknown;
    };
    if (
      item.filterType === "text" &&
      textOperators.includes(item.type as TextOperator) &&
      typeof item.filter === "string" &&
      item.filter.trim()
    )
      out.push({
        id,
        filter: { kind: "text", op: "contains", value: item.filter.trim() },
      });
    else if (
      item.filterType === "number" &&
      numberOperators.includes(item.type as NumberOperator) &&
      typeof item.filter === "number"
    ) {
      const op = item.type as NumberOperator;
      if (op === "inRange" && typeof item.filterTo !== "number") continue;
      out.push({
        id,
        filter: {
          kind: "number",
          op,
          value: item.filter,
          ...(op === "inRange" ? { to: item.filterTo as number } : {}),
        },
      });
    }
  }
  return out;
}

/** The grid's filter model showing the server's filters. */
export function toFilterModel(filters: readonly ColumnFilter[]): FilterModel {
  const model: FilterModel = {};
  for (const { id, filter } of filters)
    model[id] =
      filter.kind === "text"
        ? { filterType: "text", type: filter.op, filter: filter.value }
        : {
            filterType: "number",
            type: filter.op,
            filter: filter.value,
            ...(filter.to !== undefined ? { filterTo: filter.to } : {}),
          };
  return model;
}

export function sameQuery(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Texts of the grid (pagination, filter menus, selection) in the interface language. */
export function gridLocaleText(
  locale: string,
  pseudo: boolean,
): Record<string, string> {
  const base = locale.startsWith("fr")
    ? AG_GRID_LOCALE_FR
    : locale.startsWith("es")
      ? AG_GRID_LOCALE_ES
      : locale.startsWith("de")
        ? AG_GRID_LOCALE_DE
        : AG_GRID_LOCALE_EN;
  return pseudo ? pseudoMessages(base) : base;
}

/** Same line icons as the rest of the interface (Lucide shapes, ISC). */
function icon(paths: string): string {
  return `<svg class="data-grid-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const funnel =
  '<path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"/>';
const cross = '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>';
const chevronDown = '<path d="m6 9 6 6 6-6"/>';
const grip =
  '<circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/>';

export const gridIcons: Record<string, string> = {
  sortAscending: icon('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>'),
  sortDescending: icon('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>'),
  filter: icon(funnel),
  filterActive: icon(funnel),
  first: icon('<path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/>'),
  previous: icon('<path d="m15 18-6-6 6-6"/>'),
  next: icon('<path d="m9 18 6-6-6-6"/>'),
  last: icon('<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>'),
  selectOpen: icon(chevronDown),
  search: icon('<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>'),
  close: icon(cross),
  cancel: icon(cross),
  columnMoveMove: icon(grip),
  // Handle of a dragged row, the row moved under the pointer.
  rowDrag: icon(grip),
  rowDragMove: icon(grip),
  columnMoveLeft: icon('<path d="m15 18-6-6 6-6"/>'),
  columnMoveRight: icon('<path d="m9 18 6-6-6-6"/>'),
  columnMovePin: icon(
    '<path d="M12 17v5"/><path d="M9 10.76V6h6v4.76l2 3.24H7z"/>',
  ),
  columnMoveHide: icon(cross),
  dropNotAllowed: icon(
    '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  ),
  overlayLoading: icon('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>'),
};
