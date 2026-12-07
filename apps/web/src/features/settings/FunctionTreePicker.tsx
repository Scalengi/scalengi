import { useMemo, useState } from "react";
import type { BusinessRole } from "@scalengi/contracts";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useI18n } from "../../shared/i18n/public.js";
import {
  functionRows,
  functionTree,
  initialExpansion,
} from "./function-tree.js";

/**
 * Multiple choice of business functions in their hierarchy: chosen ones as
 * removable chips, a search that keeps the ancestors of each match, and folding.
 * Choosing a function never chooses its children: each choice is explicit.
 */
export function FunctionTreePicker({
  roles,
  selected,
  onChange,
  label,
  disabled = false,
  name,
}: {
  roles: readonly BusinessRole[];
  selected: readonly string[];
  onChange: (ids: string[]) => void;
  label: string;
  disabled?: boolean;
  /** Submits the chosen functions with a form, one hidden field per function. */
  name?: string;
}) {
  const { t } = useI18n();
  const tree = useMemo(() => functionTree(roles), [roles]);
  const [expanded, setExpanded] = useState(() =>
    initialExpansion(roles, selected),
  );
  const [search, setSearch] = useState("");
  const rows = functionRows(tree, expanded, search);
  const chosen = roles.filter((role) => selected.includes(role.id));
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...selected, id] : selected.filter((v) => v !== id));
  if (!roles.length)
    return <p className="muted">{t("settings.members.noFunctionDefined")}</p>;
  return (
    <div className="function-tree" role="group" aria-label={label}>
      {name &&
        selected.map((id) => (
          <input key={id} type="hidden" name={name} value={id} />
        ))}
      <ul
        className="function-chips"
        aria-label={t("settings.members.selectedFunctions")}
      >
        {chosen.length ? (
          chosen.map((role) => (
            <li key={role.id} className="badge">
              {role.name}
              <button
                type="button"
                className="ghost icon-button"
                aria-label={t("settings.members.removeFunction", {
                  name: role.name,
                })}
                disabled={disabled}
                onClick={() => toggle(role.id, false)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))
        ) : (
          <li className="cell-empty">{t("settings.members.noFunction")}</li>
        )}
      </ul>
      <input
        type="search"
        className="function-search"
        aria-label={t("settings.members.functionSearch")}
        placeholder={t("settings.members.functionSearch")}
        value={search}
        disabled={disabled}
        onChange={(e) => setSearch(e.currentTarget.value)}
      />
      {rows.length ? (
        <ul className="function-choices">
          {rows.map((row) => (
            <li
              key={row.role.id}
              className="function-row"
              data-depth={row.depth}
              style={{ paddingInlineStart: `${row.depth * 18}px` }}
            >
              {row.hasChildren ? (
                <button
                  type="button"
                  className="ghost icon-button function-fold"
                  aria-expanded={row.expanded}
                  aria-label={t(
                    row.expanded
                      ? "settings.members.collapseFunction"
                      : "settings.members.expandFunction",
                    { name: row.role.name },
                  )}
                  disabled={search.trim().length > 0}
                  onClick={() =>
                    setExpanded((previous) => {
                      const next = new Set(previous);
                      if (next.has(row.role.id)) next.delete(row.role.id);
                      else next.add(row.role.id);
                      return next;
                    })
                  }
                >
                  {row.expanded ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="function-fold" aria-hidden="true" />
              )}
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(row.role.id)}
                  disabled={disabled}
                  onChange={(e) => toggle(row.role.id, e.currentTarget.checked)}
                />
                {row.role.name}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t("settings.members.noFunctionMatch")}</p>
      )}
    </div>
  );
}
