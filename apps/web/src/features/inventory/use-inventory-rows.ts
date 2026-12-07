import { useCallback, useEffect, useRef, useState } from "react";
import {
  inventoryPageSchema,
  type InventoryFilter,
  type InventoryObject,
  type InventorySort,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { serverPageSize } from "../../shared/data-table/DataTable.js";
import { settingsOf, type ListState } from "./list-state.js";

type Page = Awaited<ReturnType<typeof inventoryPageSchema.parse>>;

/** Sort and filters of the grid's headers, replacing those of the state. */
export interface RowsQuery {
  sort: InventorySort[];
  filters: InventoryFilter[];
}

/**
 * Pages of `POST …/objects/query` read by the grid (the server pages, sorts and
 * filters on the server). The titles of related objects, the total and the live values
 * of the pages read are kept. Shown pages are read again when the tab comes back, and
 * every 3 s only while live values are bound.
 */
export function useInventoryRows(
  api: ApiClient,
  inventoryId: string,
  state: ListState,
) {
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [meta, setMeta] = useState<Pick<
    Page,
    "total" | "liveValues" | "sourceAttributes"
  > | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [version, setVersion] = useState(0);
  // Objects of the pages read, for the actions on a selection.
  const known = useRef(new Map<string, InventoryObject>());
  const { filters, match, sort } = settingsOf(state);
  // Columns change nothing on the server: only the query fields read the list again.
  const key = JSON.stringify({ search: state.search, filters, match, sort });
  const fetchPage = useCallback(
    (page: number, query?: RowsQuery, signal?: AbortSignal) =>
      api.request(
        `/api/v1/inventories/${inventoryId}/objects/query`,
        inventoryPageSchema,
        {
          method: "POST",
          body: {
            ...(JSON.parse(key) as object),
            ...query,
            page,
            limit: serverPageSize,
          },
          ...(signal ? { signal } : {}),
        },
      ),
    [api, inventoryId, key],
  );
  /** One page for the grid: what it says beside its rows is kept. */
  const readPage = useCallback(
    async (page: number, query: RowsQuery) => {
      try {
        const result = await fetchPage(page, query);
        for (const item of result.items) known.current.set(item.id, item);
        setTitles((current) => ({ ...current, ...result.titles }));
        setMeta({
          total: result.total,
          liveValues: result.liveValues,
          sourceAttributes: result.sourceAttributes,
        });
        setError(null);
        return result;
      } catch (cause) {
        setError(cause);
        throw cause;
      }
    },
    [fetchPage],
  );
  /** Reads the shown pages again in place: refresh, live values, after a change. */
  const reload = useCallback(() => setVersion((n) => n + 1), []);
  const live = Boolean(meta?.liveValues?.boundCount);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) reload();
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = live ? setInterval(refresh, 3000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(timer);
    };
  }, [reload, live]);
  /** Keeps one row changed in place; the grid shows it on the next read. */
  const replace = useCallback((item: InventoryObject) => {
    known.current.set(item.id, item);
  }, []);
  const item = useCallback((id: string) => known.current.get(id), []);
  return {
    titles,
    total: meta?.total ?? 0,
    liveValues: meta?.liveValues,
    /** Fields fed by the OData source, read-only on its objects. */
    sourceAttributes: meta?.sourceAttributes ?? [],
    error,
    version,
    reload,
    replace,
    item,
    fetchPage,
    readPage,
  };
}
