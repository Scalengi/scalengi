import "ag-grid-community/styles/ag-grid-no-native-widgets.css";
import "ag-grid-community/styles/ag-theme-quartz-no-font.css";
import {
  ClientSideRowModelModule,
  ColumnApiModule,
  ColumnAutoSizeModule,
  DateFilterModule,
  InfiniteRowModelModule,
  LocaleModule,
  ModuleRegistry,
  NumberFilterModule,
  PaginationModule,
  RenderApiModule,
  RowApiModule,
  RowAutoHeightModule,
  RowDragModule,
  RowSelectionModule,
  RowStyleModule,
  TextFilterModule,
  TooltipModule,
  type CellKeyDownEvent,
  type ColDef,
  type GridApi,
  type GridReadyEvent,
  type IDatasource,
  type IsRowValidDropPositionParams,
  type IsRowValidDropPositionResult,
  type RowDragEndEvent,
  type RowDropZoneParams,
  type RowClassParams,
  type RowClickedEvent,
  type SuppressKeyboardEventParams,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { pseudoLocaleEnabled, useI18n } from "../i18n/public.js";
import {
  columnKinds,
  fromFilterModel,
  fromSortModel,
  gridColumns,
  gridIcons,
  gridLocaleText,
  sameQuery,
  toFilterModel,
  type ColumnDef,
  type ColumnFiltersState,
  type FilterKind,
  type RowSelectionState,
  type SortingState,
} from "./grid.js";
import { loadAllCap, serverPageSize } from "./limits.js";

ModuleRegistry.registerModules([
  ClientSideRowModelModule,
  InfiniteRowModelModule,
  PaginationModule,
  TextFilterModule,
  NumberFilterModule,
  DateFilterModule,
  RowSelectionModule,
  RowStyleModule,
  ColumnApiModule,
  RowApiModule,
  RenderApiModule,
  RowAutoHeightModule,
  RowDragModule,
  ColumnAutoSizeModule,
  LocaleModule,
  // Header titles (headerTooltip) need it; without it, error #200.
  TooltipModule,
]);

const pageSize = 20;
const pageSizes = [pageSize, 50, 100];
const interactive =
  'input, select, textarea, button, a, label, [contenteditable="true"], [role="menu"], [role="dialog"]';

/** Query of a list sorted, filtered and paged by its server. */
export interface ServerSource<T> {
  /** The other criteria of the query (search, filter bar): a change goes back to page 1. */
  key: string;
  /** Bumped to read the shown pages again in place, after a change or for live values. */
  version: number;
  /** One page of `serverPageSize` rows, for the sort and filters of the grid. */
  fetchPage: (
    page: number,
    query: { sorting: SortingState; filters: ColumnFiltersState },
  ) => Promise<{ items: T[]; total: number }>;
  /** Sort and filters kept by the page (its URL); the grid shows and edits them. */
  sorting: SortingState;
  onSortingChange: (sorting: SortingState) => void;
  filters: ColumnFiltersState;
  onFiltersChange: (filters: ColumnFiltersState) => void;
}

/**
 * Rows dragged onto another row (unmanaged row dragging of AG Grid Community):
 * the grid only reports the drop, the page decides what it means and moves its data.
 */
export interface RowDragOptions<T> {
  canDrag: (row: T) => boolean;
  /** Whether `row` may be dropped onto `target`: the target row is highlighted. */
  canDrop: (row: T, target: T) => boolean;
  /** A drop onto a row, or onto `rootZone` (target null). */
  onDrop: (row: T, target: T | null) => void;
  /** Element outside the grid where a drop has no target row (a top level). */
  rootZone?: HTMLElement | null | undefined;
  /** Text shown under the pointer while dragging. */
  label: (row: T) => string;
}

interface CommonProps<T> {
  caption: string;
  columns: ColumnDef<T>[];
  getRowId: (row: T) => string;
  selection?: RowSelectionState | undefined;
  onSelectionChange?: ((selection: RowSelectionState) => void) | undefined;
  activeId?: string | undefined;
  onOpen: (row: T) => void;
  density?: "comfortable" | "compact";
  empty: ReactNode;
  /** Extra class of a row, for a state such as a deactivated member. */
  rowClassName?: ((row: T) => string) | undefined;
  /** Rows dragged onto other rows; the handle is drawn in the first column. */
  rowDrag?: RowDragOptions<T> | undefined;
  /** False: every row on one page, for a tree that folds instead. */
  paginate?: boolean | undefined;
}

/** Rows loaded by the page: the grid sorts, filters and pages them itself. */
interface ClientProps<T> extends CommonProps<T> {
  data: readonly T[];
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
  server?: undefined;
}

interface ServerProps<T> extends CommonProps<T> {
  server: ServerSource<T>;
  data?: undefined;
}

export type DataTableProps<T> = ClientProps<T> | ServerProps<T>;

/**
 * List of the host on a ready-made grid (AG Grid Community): sort on the
 * header (an arrow only on the sorted column, Maj+clic for a second one), a filter menu
 * per column in the header, resizable columns, keyboard navigation and a pagination bar
 * with page size and page count. The first column stays visible while scrolling sideways.
 *
 * A list whose rows the page loads (`data`) is read whole first, within `loadAllCap`
 * rows, so sorting, filters and page count cover the whole list. A list served page by
 * page (`server`) passes the grid's sort and filters to its server.
 */
export function DataGrid<T>(props: DataTableProps<T>) {
  const { t, locale } = useI18n();
  const {
    caption,
    columns,
    selection,
    onSelectionChange,
    activeId,
    density = "comfortable",
    server,
    paginate = true,
  } = props;
  const draggable = Boolean(props.rowDrag) && !props.server;
  const rootZone = props.rowDrag?.rootZone ?? null;
  const data = server ? undefined : props.data;
  const live = useRef(props);
  live.current = props;
  const container = useRef<HTMLDivElement>(null);
  const [grid, setGrid] = useState<GridApi<T> | null>(null);
  const gridRef = useRef<GridApi<T> | null>(null);
  gridRef.current = grid;
  const selectable = Boolean(onSelectionChange);
  const serverSide = Boolean(server);

  // Same kinds, same column definitions: new ones would remount every cell.
  const kindKey = JSON.stringify([...columnKinds(columns, data ?? [])]);
  const words = useMemo(
    () => ({ yes: t("dataTable.yes"), no: t("dataTable.no") }),
    [t],
  );
  const columnDefs = useMemo(() => {
    const kinds = new Map(
      JSON.parse(kindKey) as [string, FilterKind | false][],
    );
    const defs = gridColumns(columns, kinds, { server: serverSide, words });
    if (draggable && defs[0])
      defs[0] = {
        ...defs[0],
        rowDrag: (params) =>
          params.data !== undefined &&
          Boolean(live.current.rowDrag?.canDrag(params.data)),
      };
    return defs;
  }, [columns, kindKey, serverSide, words, draggable]);
  const defaultColDef = useMemo<ColDef<T>>(
    () => ({
      resizable: true,
      suppressHeaderMenuButton: true,
      // Controls inside a cell (a select, an inline editor) keep their keys.
      suppressKeyboardEvent: (params: SuppressKeyboardEventParams<T>) => {
        const target = params.event.target as HTMLElement | null;
        return Boolean(
          target &&
          !target.classList.contains("ag-cell") &&
          target.closest(interactive),
        );
      },
    }),
    [],
  );
  const localeText = useMemo(
    () => gridLocaleText(locale, pseudoLocaleEnabled),
    [locale],
  );

  // Paged list loaded by the page: the remaining pages are read, within a bound.
  const hasMore = server ? false : props.hasMore;
  const loading = server ? false : props.loading;
  const loaded = data?.length ?? 0;
  useEffect(() => {
    const current = live.current;
    if (!current.server && hasMore && !loading && loaded < loadAllCap)
      current.onLoadMore();
  }, [hasMore, loading, loaded]);

  const datasource = useCallback(
    (): IDatasource => ({
      getRows: (params) => {
        const source = live.current.server;
        if (!source) return;
        const page = Math.floor(params.startRow / serverPageSize) + 1;
        source
          .fetchPage(page, {
            sorting: fromSortModel(params.sortModel),
            filters: fromFilterModel(params.filterModel),
          })
          .then(
            (result) => params.successCallback(result.items, result.total),
            () => params.failCallback(),
          );
      },
    }),
    [],
  );

  const onGridReady = (event: GridReadyEvent<T>) => {
    container.current
      ?.querySelector('[role="grid"], [role="treegrid"]')
      ?.setAttribute("aria-label", caption);
    const source = live.current.server;
    if (source) {
      applySorting(event.api, source.sorting);
      event.api.setFilterModel(toFilterModel(source.filters));
      event.api.setGridOption("datasource", datasource());
    }
    setGrid(event.api);
  };

  // A new query of a server list starts again at its first page.
  const serverKey = server?.key;
  const shownKey = useRef(serverKey);
  useEffect(() => {
    if (!grid || serverKey === undefined || shownKey.current === serverKey)
      return;
    shownKey.current = serverKey;
    grid.purgeInfiniteCache();
    grid.paginationGoToFirstPage();
  }, [grid, serverKey]);
  const version = server?.version;
  const shownVersion = useRef(version);
  useEffect(() => {
    if (!grid || version === undefined || shownVersion.current === version)
      return;
    shownVersion.current = version;
    grid.refreshInfiniteCache();
  }, [grid, version]);
  // Sort and filters changed by the page (a saved view, the filter bar) show in the grid.
  const sortingKey = JSON.stringify(server?.sorting ?? null);
  useEffect(() => {
    const sorting = live.current.server?.sorting;
    if (!grid || !sorting) return;
    if (!sameQuery(currentSorting(grid), sorting)) applySorting(grid, sorting);
  }, [grid, sortingKey]);
  const filtersKey = JSON.stringify(server?.filters ?? null);
  useEffect(() => {
    const filters = live.current.server?.filters;
    if (!grid || !filters) return;
    if (!sameQuery(fromFilterModel(grid.getFilterModel()), filters))
      grid.setFilterModel(toFilterModel(filters));
  }, [grid, filtersKey]);

  // Selection kept by the page: cleared or changed there, shown here.
  const selectionKey = JSON.stringify(selection ?? {});
  useEffect(() => {
    if (!grid || !selectable) return;
    const wanted = live.current.selection ?? {};
    grid.forEachNode((node) => {
      const on = Boolean(node.id && wanted[node.id]);
      if (node.data !== undefined && node.isSelected() !== on)
        node.setSelected(on, false, "api");
    });
  }, [grid, selectable, selectionKey]);

  // The open row is marked in place: drawing it again would remount its cells and
  // close the editor that the same double-click opens.
  const shownActive = useRef(activeId);
  useEffect(() => {
    if (!grid || shownActive.current === activeId) return;
    const rows = [shownActive.current, activeId]
      .map((id) => (id ? grid.getRowNode(id) : undefined))
      .filter((node) => node !== undefined);
    shownActive.current = activeId;
    for (const node of rows)
      if (node.data !== undefined) node.updateData(node.data);
  }, [grid, activeId]);

  // Dragging: the row under the pointer is highlighted only when the drop is allowed.
  const isRowValidDropPosition = useCallback(
    (
      params: IsRowValidDropPositionParams<T>,
    ): IsRowValidDropPositionResult<T> => {
      const options = live.current.rowDrag;
      const from = params.source?.data;
      const over = params.overNode;
      if (!options || from === undefined || over?.data === undefined)
        return { allowed: false, position: "none", highlight: false };
      return options.canDrop(from, over.data)
        ? { allowed: true, position: "inside", target: over, highlight: true }
        : { allowed: false, position: "none", highlight: false };
    },
    [],
  );
  const onRowDragEnd = useCallback((event: RowDragEndEvent<T>) => {
    const options = live.current.rowDrag;
    const from = event.node.data;
    const over = event.overNode?.data;
    if (!options || from === undefined || over === undefined) return;
    if (options.canDrop(from, over)) options.onDrop(from, over);
  }, []);
  const rowDragText = useCallback((params: { rowNode?: { data?: T } }) => {
    const data = params.rowNode?.data;
    return data === undefined ? "" : (live.current.rowDrag?.label(data) ?? "");
  }, []);
  // The top-level zone outside the grid: a drop there has no target row.
  useEffect(() => {
    if (!grid || !rootZone || !draggable) return;
    const mark = (on: boolean) =>
      rootZone.toggleAttribute("data-drop-over", on);
    const zone: RowDropZoneParams = {
      getContainer: () => rootZone,
      onDragEnter: () => mark(true),
      onDragLeave: () => mark(false),
      onDragCancel: () => mark(false),
      onDragStop: (event) => {
        mark(false);
        const from = (event.node as { data?: T }).data;
        if (from !== undefined) live.current.rowDrag?.onDrop(from, null);
      },
    };
    grid.addRowDropZone(zone);
    return () => {
      mark(false);
      grid.removeRowDropZone(zone);
    };
  }, [grid, rootZone, draggable]);

  const getRowClass = useCallback((params: RowClassParams<T>) => {
    if (params.data === undefined) return undefined;
    return live.current.rowClassName?.(params.data) || undefined;
  }, []);
  // A rule, not a class: a rule is also taken off the row that is no longer open.
  const rowClassRules = useMemo(
    () => ({
      "data-grid-active": (params: RowClassParams<T>) =>
        params.data !== undefined &&
        live.current.getRowId(params.data) === live.current.activeId,
    }),
    [],
  );
  const getRowIdOption = useCallback(
    (params: { data: T }) => live.current.getRowId(params.data),
    [],
  );
  const onRowClicked = useCallback((event: RowClickedEvent<T>) => {
    const target = event.event?.target as HTMLElement | null | undefined;
    if (event.data === undefined || target?.closest(interactive)) return;
    live.current.onOpen(event.data);
  }, []);
  const onCellKeyDown = useCallback((event: CellKeyDownEvent<T>) => {
    const key = (event.event as KeyboardEvent | null | undefined)?.key;
    const target = event.event?.target as HTMLElement | null | undefined;
    if (key !== "Enter" || event.data === undefined) return;
    if (target && !target.classList.contains("ag-cell")) return;
    live.current.onOpen(event.data);
  }, []);
  const onSelectionChanged = useCallback(() => {
    const api = gridRef.current;
    const change = live.current.onSelectionChange;
    if (!api || !change) return;
    const next: RowSelectionState = {};
    for (const node of api.getSelectedNodes())
      if (node.id) next[node.id] = true;
    if (!sameQuery(next, live.current.selection ?? {})) change(next);
  }, []);
  const onSortChanged = useCallback(() => {
    const api = gridRef.current;
    const source = live.current.server;
    if (!api || !source) return;
    const next = currentSorting(api);
    if (!sameQuery(next, source.sorting)) source.onSortingChange(next);
  }, []);
  const onFilterChanged = useCallback(() => {
    const api = gridRef.current;
    const source = live.current.server;
    if (!api || !source) return;
    const next = fromFilterModel(api.getFilterModel());
    if (!sameQuery(next, source.filters)) source.onFiltersChange(next);
  }, []);
  const NoRows = useCallback(
    () => (
      <div className="data-grid-empty">
        {gridRef.current?.isAnyFilterPresent()
          ? t("dataTable.noMatch")
          : live.current.empty}
      </div>
    ),
    [t],
  );

  const rowSelection = useMemo(
    () =>
      selectable
        ? {
            mode: "multiRow" as const,
            checkboxes: true,
            headerCheckbox: !serverSide,
            enableClickSelection: false,
            selectAll: "filtered" as const,
          }
        : undefined,
    [selectable, serverSide],
  );
  const partial = !server && hasMore && loaded >= loadAllCap;
  return (
    <div
      ref={container}
      className={`data-grid ag-theme-quartz density-${density}`}
    >
      <AgGridReact<T>
        key={locale}
        theme="legacy"
        columnDefs={columnDefs}
        defaultColDef={defaultColDef}
        localeText={localeText}
        icons={gridIcons}
        domLayout="autoHeight"
        rowHeight={density === "compact" ? 36 : 44}
        headerHeight={40}
        accentedSort
        ensureDomOrder
        suppressDragLeaveHidesColumns
        pagination={paginate}
        paginationPageSize={pageSize}
        paginationPageSizeSelector={pageSizes}
        getRowId={getRowIdOption}
        getRowClass={getRowClass}
        rowClassRules={rowClassRules}
        {...(rowSelection ? { rowSelection } : {})}
        selectionColumnDef={{ pinned: "left", width: 44, minWidth: 44 }}
        noRowsOverlayComponent={NoRows}
        onGridReady={onGridReady}
        onRowClicked={onRowClicked}
        onCellKeyDown={onCellKeyDown}
        onSelectionChanged={onSelectionChanged}
        onSortChanged={onSortChanged}
        onFilterChanged={onFilterChanged}
        {...(draggable
          ? {
              suppressMoveWhenRowDragging: true,
              isRowValidDropPosition,
              onRowDragEnd,
              rowDragText,
            }
          : {})}
        {...(server
          ? {
              rowModelType: "infinite" as const,
              cacheBlockSize: serverPageSize,
              maxBlocksInCache: 20,
            }
          : {
              rowData: data as T[],
              loading: loading && !loaded,
            })}
      />
      {partial && (
        <p className="data-grid-note muted" role="status">
          {t("dataTable.partial", { count: loaded })}
        </p>
      )}
    </div>
  );
}

function currentSorting<T>(api: GridApi<T>): SortingState {
  return api
    .getColumnState()
    .filter((column) => column.sort)
    .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))
    .map((column) => ({ id: column.colId, desc: column.sort === "desc" }));
}

function applySorting<T>(api: GridApi<T>, sorting: SortingState) {
  api.applyColumnState({
    state: sorting.map((sort, index) => ({
      colId: sort.id,
      sort: sort.desc ? ("desc" as const) : ("asc" as const),
      sortIndex: index,
    })),
    defaultState: { sort: null },
  });
}
