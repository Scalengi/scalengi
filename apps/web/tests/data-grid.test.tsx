// The host lists run on a ready-made grid. These tests read the wrapper's
// translation of the page columns (sort, filter menus, values) and of the server query.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ICellRendererParams, ValueGetterParams } from "ag-grid-community";
import type { InventoryFilter } from "@scalengi/contracts";
import {
  DataTable,
  type ColumnDef,
} from "../src/shared/data-table/DataTable.js";
import { DataGrid } from "../src/shared/data-table/DataGrid.js";
import {
  columnKinds,
  fromFilterModel,
  fromSortModel,
  gridColumns,
  gridLocaleText,
  gridValue,
  inferKind,
  toFilterModel,
} from "../src/shared/data-table/grid.js";
import {
  fromColumnFilters,
  toColumnFilters,
} from "../src/features/inventory/column-filters.js";
import type { ListField } from "../src/features/inventory/list-fields.js";

type Row = {
  id: string;
  name: string;
  votes: number | null;
  active: boolean;
  createdAt: string | null;
  status: string;
  roles: string[];
};
const rows: Row[] = [
  {
    id: "1",
    name: "Élodie",
    votes: 10,
    active: true,
    createdAt: "2026-12-01T10:00:00Z",
    status: "open",
    roles: ["a", "b"],
  },
  {
    id: "2",
    name: "arnaud",
    votes: null,
    active: false,
    createdAt: null,
    status: "closed",
    roles: [],
  },
];
const words = { yes: "Oui", no: "Non" };
const columns: ColumnDef<Row>[] = [
  { id: "name", header: "Nom", accessorFn: (r) => r.name, size: 200 },
  { id: "votes", header: "Votes", accessorFn: (r) => r.votes, size: 80 },
  { id: "active", header: "Actif", accessorFn: (r) => r.active },
  { id: "createdAt", header: "Date", accessorFn: (r) => r.createdAt },
  {
    id: "status",
    header: "Statut",
    accessorFn: (r) => r.status,
    meta: { filter: "select", label: (s) => `Statut ${s}` },
  },
  {
    id: "roles",
    header: "Fonctions",
    accessorFn: (r) => r.roles,
    meta: { label: (id) => id.toUpperCase() },
  },
  {
    id: "hidden",
    header: "Note",
    accessorFn: (r) => r.name,
    meta: { filter: false },
  },
  {
    id: "actions",
    header: () => null,
    enableSorting: false,
    cell: () => "…",
    meta: { title: "Actions" },
  },
];

describe("grid columns", () => {
  const kinds = columnKinds(columns, rows);
  const defs = gridColumns(columns, kinds, { server: false, words });
  const byId = new Map(defs.map((d) => [d.colId, d]));

  it("infers a filter per column from its values, none without an accessor", () => {
    expect(Object.fromEntries(kinds)).toEqual({
      name: "text",
      votes: "number",
      active: "boolean",
      createdAt: "date",
      status: "select",
      roles: "select",
      hidden: false,
      actions: false,
    });
    expect(byId.get("votes")?.filter).toBe("agNumberColumnFilter");
    expect(byId.get("createdAt")?.filter).toBe("agDateColumnFilter");
    expect(byId.get("status")?.filter).toBe("agTextColumnFilter");
    expect(byId.get("hidden")?.filter).toBe(false);
    expect(byId.get("actions")?.filter).toBe(false);
    expect(inferKind([null, "", "2026-01-02"])).toBe("date");
  });

  it("sorts every column with a value, keeps the first column pinned", () => {
    expect(defs.filter((d) => d.sortable).map((d) => d.colId)).toEqual([
      "name",
      "votes",
      "active",
      "createdAt",
      "status",
      "roles",
      "hidden",
    ]);
    expect(byId.get("name")).toMatchObject({ pinned: "left", width: 200 });
    expect(byId.get("votes")).toMatchObject({ flex: 80, minWidth: 56 });
    expect(byId.get("actions")?.headerName).toBe("Actions");
    expect(byId.get("actions")?.headerComponent).toBeTypeOf("function");
  });

  it("sorts and filters what the cell shows", () => {
    const value = (id: string, row: Row) =>
      gridValue(
        columns.find((c) => c.id === id)!,
        row,
        kinds.get(id)!,
        words,
      );
    expect(value("status", rows[0]!)).toBe("Statut open");
    expect(value("roles", rows[0]!)).toBe("A, B");
    expect(value("roles", rows[1]!)).toBeNull();
    expect(value("active", rows[1]!)).toBe("Non");
    expect(value("createdAt", rows[0]!)).toEqual(
      new Date("2026-12-01T10:00:00Z"),
    );
    expect(value("votes", rows[1]!)).toBeNull();
    const getter = byId.get("status")!.valueGetter as (
      params: ValueGetterParams<Row>,
    ) => unknown;
    expect(getter({ data: rows[1] } as ValueGetterParams<Row>)).toBe(
      "Statut closed",
    );
  });

  it("ignores accents and case in text filters", () => {
    const params = byId.get("name")!.filterParams as {
      textFormatter: (value: string | null) => string | null;
    };
    expect(params.textFormatter("Élodie")).toBe("elodie");
  });

  it("renders the page's cell, or the value, and nothing for a row still loading", () => {
    const render = (id: string, data: Row | undefined) =>
      (
        byId.get(id)!.cellRenderer as (
          params: ICellRendererParams<Row>,
        ) => unknown
      )({ data, value: "x" } as ICellRendererParams<Row>);
    expect(render("actions", rows[0])).toBe("…");
    expect(render("name", rows[0])).toBe("x");
    expect(render("name", undefined)).toBeNull();
  });

  it("offers only the server's operators to a list served page by page", () => {
    const server = gridColumns(
      [
        {
          id: "title",
          header: "Titre",
          accessorFn: (r: Row) => r.name,
          meta: { filter: "text" },
        },
        {
          id: "cost",
          header: "Coût",
          accessorFn: (r: Row) => r.votes,
          meta: { filter: "number" },
        },
      ],
      new Map([
        ["title", "text"],
        ["cost", "number"],
      ]),
      { server: true, words },
    );
    expect(server[0]!.filterParams).toMatchObject({
      filterOptions: ["contains"],
      maxNumConditions: 1,
    });
    expect(
      (server[1]!.filterParams as { filterOptions: string[] }).filterOptions,
    ).toContain("inRange");
  });
});

describe("server query", () => {
  it("reads the grid's sort and filter models and shows them back", () => {
    expect(
      fromSortModel([
        { colId: "name", sort: "desc" },
        { colId: "votes", sort: "asc" },
      ]),
    ).toEqual([
      { id: "name", desc: true },
      { id: "votes", desc: false },
    ]);
    const filters = fromFilterModel({
      title: { filterType: "text", type: "contains", filter: " crm " },
      cost: { filterType: "number", type: "inRange", filter: 5, filterTo: 20 },
      blank: { filterType: "text", type: "contains", filter: "" },
      other: { filterType: "text", type: "notContains", filter: "x" },
      open: { filterType: "number", type: "inRange", filter: 5 },
    });
    expect(filters).toEqual([
      { id: "title", filter: { kind: "text", op: "contains", value: "crm" } },
      {
        id: "cost",
        filter: { kind: "number", op: "inRange", value: 5, to: 20 },
      },
    ]);
    expect(fromFilterModel(toFilterModel(filters))).toEqual(filters);
  });

  it("translates the grid's texts, and the pseudo-language for recipes", () => {
    expect(gridLocaleText("fr", false).page).toBe("Page");
    expect(gridLocaleText("es", false).noRowsToShow).not.toBe(
      gridLocaleText("en", false).noRowsToShow,
    );
    expect(gridLocaleText("de", false).noRowsToShow).not.toBe(
      gridLocaleText("en", false).noRowsToShow,
    );
    expect(gridLocaleText("en", true).page).toMatch(/^⟦.*⟧$/);
  });

  it("loads the grid with the first list, then renders it in place", () => {
    const props = {
      caption: "Liste",
      data: rows,
      columns,
      getRowId: (r: Row) => r.id,
      onOpen: () => undefined,
      hasMore: false,
      loading: false,
      onLoadMore: () => undefined,
      density: "compact" as const,
      empty: "Vide",
    };
    expect(renderToStaticMarkup(<DataTable {...props} />)).toContain(
      "data-grid-pending",
    );
    expect(renderToStaticMarkup(<DataGrid {...props} />)).toContain(
      'class="data-grid ag-theme-quartz density-compact"',
    );
  });
});

describe("inventory column filters", () => {
  const fields: ListField[] = [
    { key: "title", label: "Titre", kind: "text" },
    { key: "cost", label: "Coût", kind: "number" },
    { key: "critical", label: "Critique", kind: "boolean" },
    { key: "owner", label: "Responsable", kind: "relation" },
  ];
  const id = "00000000-0000-4000-8000-000000000009";
  it("maps the header filters to the server filters and back", () => {
    const kept: InventoryFilter = {
      field: "owner",
      op: "includes_any",
      value: [id],
    };
    const bar: InventoryFilter = { field: "critical", op: "is", value: true };
    const next = fromColumnFilters(
      [kept, bar, { field: "title", op: "contains", value: "old" }],
      [
        { id: "title", filter: { kind: "text", op: "contains", value: "crm" } },
        {
          id: "cost",
          filter: { kind: "number", op: "greaterThanOrEqual", value: 100 },
        },
      ],
      fields,
    );
    expect(next).toEqual([
      kept,
      bar,
      { field: "title", op: "contains", value: "crm" },
      { field: "cost", op: "between", value: [100, 1e15] },
    ]);
    expect(toColumnFilters(next, fields)).toEqual([
      { id: "title", filter: { kind: "text", op: "contains", value: "crm" } },
      {
        id: "cost",
        filter: { kind: "number", op: "greaterThanOrEqual", value: 100 },
      },
    ]);
    // Clearing the header filters leaves the filter bar's filters alone.
    expect(fromColumnFilters(next, [], fields)).toEqual([kept, bar]);
  });

  it("keeps a range and the bounds of the contract", () => {
    const range = fromColumnFilters(
      [],
      [
        {
          id: "cost",
          filter: { kind: "number", op: "inRange", value: 5, to: 20 },
        },
        {
          id: "title",
          filter: { kind: "number", op: "equals", value: 3 },
        },
      ],
      fields,
    );
    expect(range).toEqual([{ field: "cost", op: "between", value: [5, 20] }]);
  });
});
