import { useContentLanguages } from "../../shared/content-languages.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Rows3, Search } from "lucide-react";
import type { InventoryDefinition, InventoryObject } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import {
  DataTable,
  type ColumnDef,
  type ColumnFiltersState,
  type RowSelectionState,
  type ServerSource,
  type SortingState,
} from "../../shared/data-table/DataTable.js";
import { Empty, ErrorNotice } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import { BulkBar, downloadCsv } from "./BulkBar.js";
import {
  CellValue,
  EditableCell,
  SourceBadge,
  sourceLocked,
} from "./ListCells.js";
import { listFields, sortable, type ListField } from "./list-fields.js";
import {
  titleAttribute,
  visibleColumns,
  type ListState,
} from "./list-state.js";
import { ColumnsMenu, FilterBar } from "./ListToolbar.js";
import { ListViews } from "./ListViews.js";
import { useInventoryRows } from "./use-inventory-rows.js";
import {
  columnFilterKind,
  fromColumnFilters,
  toColumnFilters,
} from "./column-filters.js";

/**
 * Objects of one inventory: server-side search, filters and sort, chosen
 * columns, saved views, editing in place and actions on a selection. The state lives in
 * the URL; the detail of the open object stays beside the list.
 */
export function InventoryList({
  api,
  inventory,
  state,
  objectId,
  canEdit,
  onState,
  onOpen,
  onTotal,
  refreshKey,
}: {
  api: ApiClient;
  inventory: InventoryDefinition;
  state: ListState;
  objectId?: string | undefined;
  canEdit: boolean;
  onState: (state: ListState) => void;
  onOpen: (item: InventoryObject) => void;
  onTotal: (total: number) => void;
  refreshKey: number;
}) {
  const { t } = useI18n();
  const { locale: language } = useContentLanguages();
  const rows = useInventoryRows(api, inventory.id, state);
  const { reload } = rows;
  // Reload after a change made in the detail panel, not on every new query.
  const lastRefresh = useRef(refreshKey);
  useEffect(() => {
    if (lastRefresh.current === refreshKey) return;
    lastRefresh.current = refreshKey;
    reload();
  }, [refreshKey, reload]);
  useEffect(() => onTotal(rows.total), [rows.total, onTotal]);
  const [search, setSearch] = useState(state.search);
  // A search the address brings back (Back, Forward, a shared link) replaces the
  // typed one; the search this field just sent does not, so typing goes on.
  const sent = useRef(state.search);
  useEffect(() => {
    if (state.search === sent.current) return;
    sent.current = state.search;
    setSearch(state.search);
  }, [state.search]);
  useEffect(() => {
    if (search.trim() === state.search) return;
    const timer = setTimeout(() => {
      sent.current = search.trim();
      onState({ ...state, search: search.trim() });
    }, 300);
    return () => clearTimeout(timer);
  }, [search, state, onState]);
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [density, setDensity] = useState<"comfortable" | "compact">(
    "comfortable",
  );
  const fields = useMemo(() => listFields(inventory, t), [inventory, t]);
  const title = titleAttribute(inventory);
  const titleField = fields.find((f) => f.key === title?.key);
  // Same fields, same array: new columns on every render would remount every cell.
  const columnKeys = visibleColumns(inventory, state);
  const columnList = columnKeys.join("\n");
  const shown = useMemo(
    () =>
      (columnList ? columnList.split("\n") : [])
        .map((key) => fields.find((f) => f.key === key))
        .filter((f): f is ListField => Boolean(f)),
    [columnList, fields],
  );
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.key !== "/" ||
        target?.closest("input, textarea, select, [contenteditable]")
      )
        return;
      event.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);
  // A reload gives new titles: columns rebuilt on it would remount the cells and lose an
  // open editor and its draft, so cells read live values through a ref.
  const live = useRef({
    titles: rows.titles,
    replace: rows.replace,
    reload,
    sourceAttributes: rows.sourceAttributes,
  });
  live.current = {
    titles: rows.titles,
    replace: rows.replace,
    reload,
    sourceAttributes: rows.sourceAttributes,
  };
  const cell = useCallback(
    (field: ListField) =>
      ({ row }: { row: { original: InventoryObject } }) =>
        canEdit &&
        !sourceLocked(
          row.original,
          live.current.sourceAttributes,
          field.key,
        ) ? (
          <EditableCell
            api={api}
            inventoryId={inventory.id}
            field={field}
            item={row.original}
            titles={live.current.titles}
            onSaved={(saved) => {
              // Kept for the selection, then the shown pages are read again: the
              // server decides filters, sort order and total.
              live.current.replace(saved);
              live.current.reload();
            }}
            onConflict={() => live.current.reload()}
          />
        ) : (
          <CellValue
            field={field}
            item={row.original}
            titles={live.current.titles}
          />
        ),
    [api, inventory.id, canEdit],
  );
  const columns = useMemo<ColumnDef<InventoryObject>[]>(
    () =>
      [titleField, ...shown]
        .filter((f): f is ListField => Boolean(f))
        .map((field, index) => ({
          id: field.key,
          header: field.label,
          // Only columns with an accessor sort and filter; the server does both.
          accessorFn: (item: InventoryObject) =>
            field.kind === "date" ? item.updatedAt : item.values[field.key],
          enableSorting: sortable(field),
          meta: { filter: columnFilterKind(field) },
          size:
            index === 0
              ? 260
              : field.kind === "number" || field.kind === "date"
                ? 130
                : 200,
          cell:
            index === 0
              ? ({ row }) => (
                  <span className="cell-title">
                    <CellValue
                      field={field}
                      item={row.original}
                      titles={live.current.titles}
                    />
                    <SourceBadge item={row.original} />
                  </span>
                )
              : cell(field),
        })),
    [titleField, shown, cell],
  );
  const sorting: SortingState = state.sort.map((s) => ({
    id: s.field,
    desc: s.direction === "desc",
  }));
  const toSort = (next: SortingState) =>
    next.slice(0, 2).map((s) => ({
      field: s.id,
      direction: s.desc ? ("desc" as const) : ("asc" as const),
    }));
  const toFilters = (next: ColumnFiltersState) =>
    fromColumnFilters(state.filters, next, fields);
  // Sort and header filters come from the grid; the rest of the query starts it again.
  const server: ServerSource<InventoryObject> = {
    key: JSON.stringify({
      search: state.search,
      filters: fromColumnFilters(state.filters, [], fields),
      match: state.match,
    }),
    version: rows.version,
    fetchPage: (page, query) =>
      rows.readPage(page, {
        sort: toSort(query.sorting),
        filters: toFilters(query.filters),
      }),
    sorting,
    onSortingChange: (next) => onState({ ...state, sort: toSort(next) }),
    filters: toColumnFilters(state.filters, fields),
    onFiltersChange: (next) => {
      setSelection({});
      onState({ ...state, filters: toFilters(next) });
    },
  };
  const selected = Object.keys(selection)
    .map((id) => rows.item(id))
    .filter((item): item is InventoryObject => item !== undefined);
  const exportAll = async () => {
    const all: InventoryObject[] = [];
    let titles = { ...rows.titles };
    for (let page = 1; page <= 200; page += 1) {
      const result = await rows.fetchPage(page);
      all.push(...result.items);
      titles = { ...titles, ...result.titles };
      if (page * 50 >= result.total) break;
    }
    downloadCsv(
      `${inventory.name}.csv`,
      [titleField!, ...shown],
      all,
      titles,
      language,
    );
  };
  return (
    <section className="inventory-list" aria-label={inventory.name}>
      <div
        className="inventory-list-tools"
        role="toolbar"
        aria-label={t("inventory.objectTools")}
      >
        <label className="search-control">
          <Search size={16} />
          <input
            ref={searchBox}
            type="search"
            aria-label={t("inventory.search")}
            placeholder={t("inventory.list.searchPlaceholder")}
            maxLength={120}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <kbd aria-hidden>/</kbd>
        </label>
        <ListViews
          api={api}
          inventoryId={inventory.id}
          state={state}
          onOpen={onState}
        />
        <span className="toolbar-spacer" />
        <ColumnsMenu
          inventory={inventory}
          columns={columnKeys}
          onChange={(next) => onState({ ...state, columns: next })}
          onReset={() => onState({ ...state, columns: [] })}
        />
        <button
          type="button"
          className="ghost"
          aria-pressed={density === "compact"}
          title={t("inventory.list.density")}
          aria-label={t("inventory.list.density")}
          onClick={() =>
            setDensity((d) => (d === "compact" ? "comfortable" : "compact"))
          }
        >
          <Rows3 size={16} />
        </button>
      </div>
      <FilterBar
        api={api}
        inventory={inventory}
        state={state}
        titles={rows.titles}
        onChange={(next) => {
          setSelection({});
          onState(next);
        }}
      />
      {rows.error !== null && <ErrorNotice error={rows.error} retry={reload} />}
      <DataTable
        caption={inventory.name}
        columns={columns}
        getRowId={(item) => item.id}
        server={server}
        selection={selection}
        onSelectionChange={setSelection}
        activeId={objectId}
        onOpen={onOpen}
        density={density}
        empty={
          <Empty
            title={
              state.filters.length || state.search
                ? t("inventory.list.noMatch")
                : t("inventory.noObject")
            }
          />
        }
      />
      <footer className="inventory-list-status" role="status">
        {t("inventory.list.count", { count: rows.total })}
        {rows.liveValues &&
          rows.liveValues.boundCount > 0 &&
          ` · ${t("inventory.list.live")}`}
        {!selected.length && rows.total > 0 && (
          <button
            type="button"
            className="ghost"
            onClick={() => void exportAll()}
          >
            {t("inventory.list.exportAll")}
          </button>
        )}
      </footer>
      {selected.length > 0 && (
        <BulkBar
          api={api}
          inventoryId={inventory.id}
          fields={fields.filter((f) => f.kind !== "date")}
          selected={selected}
          canEdit={canEdit}
          onExport={() =>
            downloadCsv(
              `${inventory.name}.csv`,
              [titleField!, ...shown],
              selected,
              rows.titles,
              language,
            )
          }
          onClear={() => setSelection({})}
          onDone={() => {
            setSelection({});
            reload();
          }}
        />
      )}
    </section>
  );
}
