import { useCallback, useEffect, useRef, useState } from "react";

const LIMIT = 50;

/**
 * A searchable list read page by page from a `listSearchInput` endpoint:
 * pages are appended while scrolling, and a new search keeps the rows on screen until
 * its first page arrives. Same behaviour as the inventory list.
 */
export function usePagedList<T extends { id: string }>(
  fetchPage: (
    query: URLSearchParams,
    signal?: AbortSignal,
  ) => Promise<{ items: T[]; total: number }>,
) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const read = useCallback(
    (page: number, signal?: AbortSignal) =>
      fetchPage(
        new URLSearchParams({
          search: term,
          page: String(page),
          limit: String(LIMIT),
        }),
        signal,
      ),
    [fetchPage, term],
  );
  /** Loads pages 1…count again in place, after a change or a new search. */
  const reload = useCallback(
    async (count = 1, signal?: AbortSignal) => {
      const current = ++generation.current;
      setLoading(true);
      try {
        const rows: T[] = [];
        let size = 0;
        let loaded = 0;
        for (let page = 1; page <= Math.max(1, count); page += 1) {
          const result = await read(page, signal);
          rows.push(...result.items);
          size = result.total;
          loaded = page;
          if (page * LIMIT >= result.total) break;
        }
        if (current !== generation.current) return;
        setItems(rows);
        setTotal(size);
        setPages(loaded);
        setError(null);
      } catch (cause) {
        if (current === generation.current && !signal?.aborted) setError(cause);
      } finally {
        if (current === generation.current) setLoading(false);
      }
    },
    [read],
  );
  useEffect(() => {
    const controller = new AbortController();
    void reload(1, controller.signal);
    return () => controller.abort();
  }, [reload]);
  const loadMore = useCallback(async () => {
    if (loading || items.length >= total) return;
    const current = generation.current;
    setLoading(true);
    try {
      const next = await read(pages + 1);
      if (current !== generation.current) return;
      setItems((rows) => {
        const seen = new Set(rows.map((r) => r.id));
        return [...rows, ...next.items.filter((r) => !seen.has(r.id))];
      });
      setTotal(next.total);
      setPages((n) => n + 1);
    } catch (cause) {
      setError(cause);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [loading, items.length, total, pages, read]);
  const refresh = useCallback(() => reload(pages), [reload, pages]);
  // A row changed in place (an inline edit) is updated without reloading the list.
  const patch = useCallback(
    (id: string, change: (item: T) => T) =>
      setItems((rows) =>
        rows.map((row) => (row.id === id ? change(row) : row)),
      ),
    [],
  );
  return {
    patch,
    search,
    setSearch,
    items,
    total,
    loading,
    error,
    hasMore: items.length < total,
    loadMore,
    reload: refresh,
  };
}
