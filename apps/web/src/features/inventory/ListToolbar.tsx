import { useRef, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  ListFilter,
  Plus,
  X,
} from "lucide-react";
import { inventoryPageSchema, type InventoryFilter } from "@scalengi/contracts";
import { AnchoredPopover } from "../../shared/AnchoredPopover.js";
import type { ApiClient } from "../../shared/api.js";
import { Button, Field } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  listFields,
  operators,
  type FilterOp,
  type ListField,
} from "./list-fields.js";
import type { ListState } from "./list-state.js";
import type { InventoryDefinition } from "@scalengi/contracts";

const day = (iso: string) => iso.slice(0, 10);

/** Active filters as removable chips, and the editor that adds one. */
export function FilterBar({
  api,
  inventory,
  state,
  titles,
  onChange,
}: {
  api: ApiClient;
  inventory: InventoryDefinition;
  state: ListState;
  titles: Record<string, string>;
  onChange: (state: ListState) => void;
}) {
  const { t, locale } = useI18n();
  const fields = listFields(inventory, t);
  const anchor = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const describe = (filter: InventoryFilter) => {
    const field = fields.find((f) => f.key === filter.field);
    const op = t(`inventory.list.ops.${filter.op}`);
    const value =
      "value" in filter
        ? Array.isArray(filter.value) && filter.op === "between"
          ? `${filter.value[0].toLocaleString(locale)} – ${filter.value[1].toLocaleString(locale)}`
          : Array.isArray(filter.value)
            ? filter.value
                .map(
                  (id) =>
                    field?.options?.find((o) => o.id === id)?.label ??
                    titles[id] ??
                    "…",
                )
                .join(", ")
            : typeof filter.value === "boolean"
              ? t(filter.value ? "inventory.yes" : "inventory.no")
              : typeof filter.value === "number"
                ? filter.value.toLocaleString(locale)
                : filter.op === "before" || filter.op === "after"
                  ? new Date(filter.value).toLocaleDateString(locale)
                  : t("common.quoted", { text: filter.value })
        : "";
    return `${field?.label ?? filter.field} ${op} ${value}`.trim();
  };
  const remove = (index: number) =>
    onChange({
      ...state,
      filters: state.filters.filter((_, i) => i !== index),
    });
  return (
    <div
      className="list-filters"
      role="group"
      aria-label={t("inventory.list.filters")}
    >
      {state.filters.map((filter, index) => {
        const label = describe(filter);
        return (
          <span key={`${filter.field}-${index}`} className="filter-chip">
            <span>{label}</span>
            <button
              type="button"
              className="ghost"
              aria-label={t("inventory.list.removeFilter", { label })}
              onClick={() => remove(index)}
            >
              <X size={14} />
            </button>
          </span>
        );
      })}
      {state.filters.length > 1 && (
        <select
          aria-label={t("inventory.list.match")}
          value={state.match}
          onChange={(e) =>
            onChange({
              ...state,
              match: e.target.value === "any" ? "any" : "all",
            })
          }
        >
          <option value="all">{t("inventory.list.matchAll")}</option>
          <option value="any">{t("inventory.list.matchAny")}</option>
        </select>
      )}
      <button
        type="button"
        ref={anchor}
        className="ghost"
        aria-expanded={adding}
        disabled={state.filters.length >= 10}
        onClick={() => setAdding(true)}
      >
        {state.filters.length ? <Plus size={16} /> : <ListFilter size={16} />}
        {state.filters.length
          ? t("inventory.list.addFilter")
          : t("inventory.list.filters")}
      </button>
      {state.filters.length > 0 && (
        <Button
          className="ghost"
          onClick={() => onChange({ ...state, filters: [] })}
        >
          {t("inventory.list.clearFilters")}
        </Button>
      )}
      {adding && (
        <AnchoredPopover
          anchor={anchor}
          title={t("inventory.list.addFilter")}
          side="bottom-start"
          width={360}
          onClose={() => setAdding(false)}
        >
          <FilterEditor
            api={api}
            fields={fields}
            onAdd={(filter) => {
              onChange({ ...state, filters: [...state.filters, filter] });
              setAdding(false);
            }}
          />
        </AnchoredPopover>
      )}
    </div>
  );
}

function FilterEditor({
  api,
  fields,
  onAdd,
}: {
  api: ApiClient;
  fields: ListField[];
  onAdd: (filter: InventoryFilter) => void;
}) {
  const { t } = useI18n();
  const [key, setKey] = useState(fields[0]?.key ?? "");
  const field = fields.find((f) => f.key === key) ?? fields[0]!;
  const [op, setOp] = useState<FilterOp>(operators[field.kind][0]!);
  const [text, setText] = useState("");
  const [low, setLow] = useState("");
  const [high, setHigh] = useState("");
  const [flag, setFlag] = useState(true);
  const [ids, setIds] = useState<string[]>([]);
  const choose = (next: string) => {
    const f = fields.find((x) => x.key === next) ?? field;
    setKey(next);
    setOp(operators[f.kind][0]!);
    setIds([]);
  };
  const build = (): InventoryFilter | null => {
    const base = { field: field.key };
    switch (op) {
      case "empty":
      case "not_empty":
        return { ...base, op };
      case "contains":
      case "equals":
        return text.trim() ? { ...base, op, value: text.trim() } : null;
      case "eq":
      case "lt":
      case "gt":
        return low !== "" && Number.isFinite(Number(low))
          ? { ...base, op, value: Number(low) }
          : null;
      case "between":
        return low !== "" && high !== ""
          ? { ...base, op, value: [Number(low), Number(high)] }
          : null;
      case "is":
        return { ...base, op, value: flag };
      case "includes_any":
        return ids.length ? { ...base, op, value: ids } : null;
      case "before":
      case "after":
        return text ? { ...base, op, value: `${text}T00:00:00Z` } : null;
    }
  };
  const filter = build();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (filter) onAdd(filter);
  };
  return (
    <form className="filter-editor" onSubmit={submit}>
      <Field label={t("inventory.list.field")}>
        <select
          value={field.key}
          onChange={(e) => choose(e.target.value)}
          data-autofocus
        >
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t("inventory.list.operator")}>
        <select value={op} onChange={(e) => setOp(e.target.value as FilterOp)}>
          {operators[field.kind].map((o) => (
            <option key={o} value={o}>
              {t(`inventory.list.ops.${o}`)}
            </option>
          ))}
        </select>
      </Field>
      {(op === "contains" || op === "equals") && (
        <Field label={t("inventory.list.value")}>
          <input
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      )}
      {(op === "before" || op === "after") && (
        <Field label={t("inventory.list.value")}>
          <input
            type="date"
            value={day(text)}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      )}
      {(op === "eq" || op === "lt" || op === "gt" || op === "between") && (
        <div className="filter-range">
          <Field
            label={
              op === "between"
                ? t("inventory.list.from")
                : t("inventory.list.value")
            }
          >
            <input
              type="number"
              value={low}
              onChange={(e) => setLow(e.target.value)}
            />
          </Field>
          {op === "between" && (
            <Field label={t("inventory.list.to")}>
              <input
                type="number"
                value={high}
                onChange={(e) => setHigh(e.target.value)}
              />
            </Field>
          )}
        </div>
      )}
      {op === "is" && (
        <Field label={t("inventory.list.value")}>
          <select
            value={String(flag)}
            onChange={(e) => setFlag(e.target.value === "true")}
          >
            <option value="true">{t("inventory.yes")}</option>
            <option value="false">{t("inventory.no")}</option>
          </select>
        </Field>
      )}
      {op === "includes_any" && field.options && (
        // A choice filters on its options.
        <fieldset className="choice-filter">
          <legend>{t("inventory.list.value")}</legend>
          {field.options.map((o) => (
            <label key={o.id}>
              <input
                type="checkbox"
                checked={ids.includes(o.id)}
                onChange={(e) =>
                  setIds(
                    e.target.checked
                      ? [...ids, o.id]
                      : ids.filter((id) => id !== o.id),
                  )
                }
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      )}
      {op === "includes_any" && field.target && (
        <RelationPicker
          api={api}
          inventoryId={field.target}
          selected={ids}
          onChange={setIds}
        />
      )}
      <Button type="submit" className="primary" disabled={!filter}>
        {t("inventory.list.apply")}
      </Button>
    </form>
  );
}

/** Objects of the target inventory, found by search: their ids are the filter value. */
function RelationPicker({
  api,
  inventoryId,
  selected,
  onChange,
}: {
  api: ApiClient;
  inventoryId: string;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{ id: string; title: string }[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const run = async (value: string) => {
    setSearch(value);
    const page = await api.request(
      `/api/v1/inventories/${inventoryId}/objects?${new URLSearchParams({ search: value, page: "1", limit: "20" }).toString()}`,
      inventoryPageSchema,
    );
    const title =
      page.inventory.attributes.find((a) => a.key === "title") ??
      page.inventory.attributes[0];
    const rows = page.items.map((item) => ({
      id: item.id,
      title: String((title && item.values[title.key]) ?? item.id),
    }));
    setFound(rows);
    setNames((known) => ({
      ...known,
      ...Object.fromEntries(rows.map((r) => [r.id, r.title])),
    }));
  };
  return (
    <div className="relation-picker">
      <Field label={t("inventory.list.value")}>
        <input
          type="search"
          value={search}
          placeholder={t("inventory.list.searchTarget")}
          onChange={(e) => void run(e.target.value)}
          onFocus={() => {
            if (!found.length) void run(search);
          }}
        />
      </Field>
      <ul>
        {[...new Set([...selected, ...found.map((f) => f.id)])].map((id) => (
          <li key={id}>
            <label>
              <input
                type="checkbox"
                checked={selected.includes(id)}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...selected, id]
                      : selected.filter((x) => x !== id),
                  )
                }
              />
              {names[id] ?? id}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Visible columns, in order; the title column always stays first. */
export function ColumnsMenu({
  inventory,
  columns,
  onChange,
  onReset,
}: {
  inventory: InventoryDefinition;
  columns: string[];
  onChange: (columns: string[]) => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const title =
    inventory.attributes.find((a) => a.key === "title") ??
    inventory.attributes[0];
  const fields = listFields(inventory, t).filter((f) => f.key !== title?.key);
  // Shown columns first, then the others, captured when the menu opens: a line never
  // jumps under the pointer when it is ticked; only the arrows reorder.
  const [order, setOrder] = useState<string[]>([]);
  const openMenu = () => {
    setOrder([
      ...columns,
      ...fields.map((f) => f.key).filter((key) => !columns.includes(key)),
    ]);
    setOpen(true);
  };
  const ordered = order
    .map((key) => fields.find((f) => f.key === key))
    .filter((f): f is ListField => Boolean(f))
    .filter((f) => f.label.toLowerCase().includes(search.trim().toLowerCase()));
  const move = (key: string, delta: number) => {
    const index = columns.indexOf(key);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= columns.length) return;
    const next = [...columns];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
    const other = next[index]!;
    setOrder((keys) =>
      keys.map((k) => (k === key ? other : k === other ? key : k)),
    );
  };
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="ghost"
        aria-expanded={open}
        onClick={openMenu}
      >
        <Columns3 size={16} />
        {t("inventory.list.columns")}
      </button>
      {open && (
        <AnchoredPopover
          anchor={anchor}
          title={t("inventory.list.columns")}
          width={320}
          onClose={() => setOpen(false)}
        >
          <div className="columns-menu">
            <input
              type="search"
              aria-label={t("inventory.list.searchColumns")}
              placeholder={t("inventory.list.searchColumns")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <ul>
              {ordered.map((field) => {
                const shown = columns.includes(field.key);
                return (
                  <li key={field.key}>
                    <label>
                      <input
                        type="checkbox"
                        checked={shown}
                        onChange={() =>
                          onChange(
                            shown
                              ? columns.filter((k) => k !== field.key)
                              : [...columns, field.key],
                          )
                        }
                      />
                      {field.label}
                    </label>
                    {shown && (
                      <span className="columns-move">
                        <button
                          type="button"
                          className="ghost"
                          aria-label={t("inventory.list.moveUp", {
                            label: field.label,
                          })}
                          onClick={() => move(field.key, -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          aria-label={t("inventory.list.moveDown", {
                            label: field.label,
                          })}
                          onClick={() => move(field.key, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <Button className="ghost" onClick={onReset}>
              {t("inventory.list.resetColumns")}
            </Button>
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}
