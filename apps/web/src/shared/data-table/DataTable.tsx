import { lazy, Suspense } from "react";
import type { DataGrid, DataTableProps } from "./DataGrid.js";

export type {
  DataTableProps,
  RowDragOptions,
  ServerSource,
} from "./DataGrid.js";
export type {
  ColumnDef,
  ColumnFilter,
  ColumnFiltersState,
  FilterKind,
  GridFilter,
  NumberOperator,
  RowSelectionState,
  SortingState,
} from "./grid.js";
export { loadAllCap, serverPageSize } from "./limits.js";

// The grid is loaded with the first list shown: other screens do not download it.
const Grid = lazy(() =>
  import("./DataGrid.js").then((module) => ({ default: module.DataGrid })),
) as unknown as typeof DataGrid;

/** Shared list of the host: see `DataGrid`. */
export function DataTable<T>(props: DataTableProps<T>) {
  return (
    <Suspense
      fallback={<div className="data-grid data-grid-pending" aria-busy />}
    >
      <Grid<T> {...props} />
    </Suspense>
  );
}
