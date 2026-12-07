import { useI18n } from "./i18n/public.js";
import { useEffect, useState } from "react";
import { Search, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./ui.js";

export function useListQuery() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ search: "", page: 1 });
  useEffect(() => {
    const timer = setTimeout(
      () => setQuery({ search: search.trim(), page: 1 }),
      300,
    );
    return () => clearTimeout(timer);
  }, [search]);
  return {
    search,
    setSearch,
    page: query.page,
    parameters: new URLSearchParams({
      search: query.search,
      page: String(query.page),
      limit: "24",
    }).toString(),
    setPage: (page: number) => setQuery((q) => ({ ...q, page })),
  };
}
export function ListSearch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="search-control">
      <Search size={16} />
      <input
        type="search"
        aria-label={label}
        placeholder={t("common.searchPlaceholder", { label })}
        maxLength={120}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
export function ListPagination({
  total,
  page,
  limit,
  onPage,
}: {
  total: number;
  page: number;
  limit: number;
  onPage: (page: number) => void;
}) {
  const { t, formatNumber } = useI18n();
  return (
    <nav className="pagination" aria-label={t("pagination.label")}>
      <span aria-live="polite">
        {total && (page - 1) * limit < total
          ? t("pagination.range", {
              from: formatNumber((page - 1) * limit + 1),
              to: formatNumber(Math.min(page * limit, total)),
              total: formatNumber(total),
            })
          : t("pagination.empty")}
      </span>
      <Button
        aria-label={t("pagination.previous")}
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeft size={16} />
      </Button>
      <Button
        aria-label={t("pagination.next")}
        disabled={page * limit >= total}
        onClick={() => onPage(page + 1)}
      >
        <ChevronRight size={16} />
      </Button>
    </nav>
  );
}
