import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  ReactNode,
  RefObject,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Plus,
  Trash2,
} from "lucide-react";
import { ErrorNotice } from "../ui.js";
import "./style.css";
import { useI18n } from "../i18n/public.js";

/** Shared root keeps compact controls stable in every host inspector. */
export function PropertyList({
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  ref?: RefObject<HTMLDivElement | null>;
}) {
  return <div {...props} className={`property-controls ${className}`} />;
}
export function PropertyRow({
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`property-row ${className}`} />;
}
export function PropertyAddButton({
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button {...props} type="button" className={`property-add ${className}`}>
      <Plus size={14} />
      {children}
    </button>
  );
}
export function PropertyRemoveButton({
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...props} type="button" className={`property-remove ${className}`}>
      <Trash2 size={12} />
    </button>
  );
}
/** The browser top layer escapes scrolling inspectors while retaining the host's CSS scope. */
export function useAnchoredPropertyMenu(
  open: boolean,
  trigger: RefObject<HTMLButtonElement | null>,
  menu: RefObject<HTMLDivElement | null>,
  overlap = false,
  /** Width of a menu below its trigger; names longer than a role need more. */
  menuWidth = 128,
) {
  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const popup = menu.current;
    popup.showPopover();
    function position() {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(
        overlap ? Math.max(220, anchor.width) : menuWidth,
        window.innerWidth - 16,
      );
      popup.style.width = `${width}px`;
      popup.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`;
      popup.style.top = `${Math.max(8, Math.min(overlap ? anchor.top : anchor.bottom + 4, window.innerHeight - popup.offsetHeight - 8))}px`;
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open, trigger, menu, overlap, menuWidth]);
}
export type PropertyOption = { id: string; label: string; caption?: string };
export type PropertyOptions<T> = {
  items: T[];
  hasNext?: boolean;
  canCreate?: boolean;
};
export function PropertyCombobox<T extends PropertyOption>({
  label,
  searchLabel,
  listLabel,
  loadOptions,
  onSelect,
  renderIcon,
  renderValue,
  disabled = false,
  selectedIds = [],
  before,
  onCreate,
  createLabel,
  resetKey,
  className = "",
  defaultOpen = false,
}: {
  label: string;
  searchLabel: string;
  listLabel: string;
  loadOptions: (
    query: string,
    page: number,
    signal: AbortSignal,
  ) => Promise<PropertyOptions<T>>;
  onSelect: (option: T) => Promise<void>;
  renderIcon?: (option: T) => ReactNode;
  renderValue?: (option: T) => ReactNode;
  disabled?: boolean;
  selectedIds?: readonly string[];
  before?: ReactNode;
  onCreate?: () => void;
  createLabel?: string;
  resetKey?: string;
  className?: string;
  /** Opens the list on mount, when the combobox is shown by an explicit action. */
  defaultOpen?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(1);
  const [data, setData] = useState<PropertyOptions<T>>({ items: [] });
  const [loading, setLoading] = useState(false),
    [selecting, setSelecting] = useState(false),
    [error, setError] = useState<unknown>(null),
    [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const alive = useRef(true),
    inFlight = useRef(false);
  const listId = useId();
  const enabled = open && !disabled;
  useAnchoredPropertyMenu(enabled, trigger, menu, true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setQuery("");
    setPage(1);
    setData({ items: [] });
    setActive(0);
  }, [resetKey]);
  useEffect(() => {
    if (!enabled) {
      setData({ items: [] });
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setData({ items: [] });
    setError(null);
    const timer = setTimeout(() => {
      void loadOptions(query.trim(), page, controller.signal)
        .then((options) => {
          if (!controller.signal.aborted) {
            setData(options);
            setActive(0);
            setLoading(false);
          }
        })
        .catch((failure) => {
          if (!controller.signal.aborted) {
            setError(failure);
            setLoading(false);
          }
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query, page, loadOptions]);
  useEffect(() => {
    if (enabled && !selecting) input.current?.focus();
  }, [enabled, selecting]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!enabled) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [enabled]);
  async function select(option: T) {
    if (disabled || inFlight.current || selectedIds.includes(option.id)) return;
    inFlight.current = true;
    setSelecting(true);
    setError(null);
    try {
      await onSelect(option);
      if (alive.current) {
        setOpen(false);
        trigger.current?.focus();
      }
    } catch (failure) {
      if (alive.current) setError(failure);
    } finally {
      inFlight.current = false;
      if (alive.current) setSelecting(false);
    }
  }
  function move(direction: number) {
    let next = active + direction;
    while (
      next >= 0 &&
      next < data.items.length &&
      selectedIds.includes(data.items[next]!.id)
    )
      next += direction;
    if (next >= 0 && next < data.items.length) {
      setActive(next);
      menu.current
        ?.querySelector(`#${CSS.escape(listId)}-${next}`)
        ?.scrollIntoView({ block: "nearest" });
    }
  }
  return (
    <div
      className={`property-combobox ${className}`}
      ref={root}
      onBlur={(event) => {
        if (inFlight.current) return;
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && enabled) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      {before}
      <button
        type="button"
        ref={trigger}
        className="property-choice-trigger"
        role="combobox"
        aria-label={label}
        aria-expanded={enabled}
        aria-controls={listId}
        disabled={disabled || selecting}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {t("common.selectEllipsis")}
        <ChevronsUpDown size={12} />
      </button>
      {enabled && (
        <div popover="manual" ref={menu} className="property-choice-menu">
          <input
            ref={input}
            role="combobox"
            aria-label={searchLabel}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={
              data.items[active] ? `${listId}-${active}` : undefined
            }
            placeholder={t("controls.search")}
            maxLength={120}
            value={query}
            disabled={selecting}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                move(event.key === "ArrowDown" ? 1 : -1);
              }
              if (event.key === "Enter") {
                event.preventDefault();
                if (data.items[active]) void select(data.items[active]);
              }
            }}
          />
          {loading && <p role="status">{t("controls.loading")}</p>}
          {selecting && <p role="status">{t("controls.selecting")}</p>}
          {error != null && <ErrorNotice error={error} />}
          {!loading && error == null && !data.items.length && (
            <p>{t("controls.noResult")}</p>
          )}
          <div
            id={listId}
            role="listbox"
            aria-label={listLabel}
            className="property-options"
            aria-busy={loading || selecting}
          >
            {data.items.map((option, index) => (
              <button
                type="button"
                role="option"
                key={option.id}
                id={`${listId}-${index}`}
                aria-selected={selectedIds.includes(option.id)}
                aria-disabled={selectedIds.includes(option.id)}
                data-active={active === index}
                disabled={selecting || selectedIds.includes(option.id)}
                onPointerMove={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void select(option)}
              >
                {renderIcon?.(option)}
                <span className="property-option-name">
                  <strong>{option.label}</strong>
                  {option.caption && <small>{option.caption}</small>}
                </span>
                {renderValue?.(option)}
                {selectedIds.includes(option.id) && (
                  <Check size={13} aria-label={t("controls.alreadyLinked")} />
                )}
              </button>
            ))}
          </div>
          {(page > 1 || data.hasNext) && (
            <div className="property-choice-pages">
              <button
                type="button"
                aria-label={t("pagination.previous")}
                aria-disabled={loading || selecting || page === 1}
                onClick={() => {
                  if (!loading && !selecting && page > 1) setPage(page - 1);
                }}
              >
                <ChevronLeft size={14} />
              </button>
              <span>{t("controls.page", { page })}</span>
              <button
                type="button"
                aria-label={t("pagination.next")}
                aria-disabled={loading || selecting || !data.hasNext}
                onClick={() => {
                  if (!loading && !selecting && data.hasNext) setPage(page + 1);
                }}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
          {onCreate && data.canCreate && (
            <button
              type="button"
              className="property-choice-create"
              disabled={selecting || loading}
              onClick={onCreate}
            >
              <Plus size={13} />
              {createLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
