import type { ReactNode } from "react";
import { Search } from "lucide-react";

/**
 * Search box and count above a list, the same as the inventory list:
 * every list of the host reads and searches the same way.
 */
export function ListBar({
  label,
  placeholder,
  search,
  onSearch,
  count,
  children,
}: {
  label: string;
  placeholder?: string | undefined;
  search: string;
  onSearch: (value: string) => void;
  count: string;
  children?: ReactNode;
}) {
  return (
    <div className="list-bar" role="toolbar" aria-label={label}>
      <label className="search-control">
        <Search size={16} />
        <input
          type="search"
          aria-label={label}
          placeholder={placeholder ?? `${label}…`}
          maxLength={120}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
      </label>
      {children}
      <span className="list-bar-count" role="status">
        {count}
      </span>
    </div>
  );
}
