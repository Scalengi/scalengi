import { useOrganizationModules } from "../../shared/modules.js";
import { useCan } from "../../shared/access.js";
import { dashboardPanels } from "../../extensions/public.js";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  LayoutGrid,
  Settings,
  ArrowUpRight,
  ArrowRight,
  Star,
  Clock,
  FileText,
  Plus,
} from "lucide-react";
import { overviewSchema, catalogsResponseSchema } from "@scalengi/contracts";
import type { Preferences, Process } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useResource } from "../../shared/use-resource.js";
import { Button, Empty, Loading, ErrorNotice } from "../../shared/ui.js";
import {
  ProcessExplorer,
  DiagramCreation,
  CatalogEntry,
  CatalogIcon,
  processFiltersFromHash,
  processHash,
  modelingHref,
} from "../catalog/public.js";
import type { ProcessFilters, ProcessParent } from "../catalog/public.js";
import { statusLabels } from "../../shared/labels.js";
import { useI18n } from "../../shared/i18n/public.js";
import { mayCreateSome } from "../../shared/catalog-rights.js";
function filtersFromHash(): ProcessFilters | null {
  return processFiltersFromHash(location.hash);
}
/** Same rule as the rest of the app: the app preference wins over the system one. */
const reducedMotion = () => {
  const preference = document.documentElement.dataset["motion"];
  if (preference === "full") return false;
  if (preference === "reduced") return true;
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
};
/**
 * The page heading (welcome or catalog name) fades in when it changes. The
 * element stays the same (no React key), only its text changes.
 */
function useHeadingFade(text: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  const previous = useRef(text);
  useEffect(() => {
    if (previous.current === text) return;
    previous.current = text;
    if (reducedMotion()) return;
    ref.current?.animate?.(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 260, easing: "ease" },
    );
  }, [text]);
  return ref;
}
/** Gap between the title column and the catalog buttons, as in dashboard.css. */
const HEADING_GAP = 24;
/**
 * On a catalog, the title sits on the row of the catalog buttons, which stay centred,
 * as long as it fits beside them; a long title or many catalogs keep the stacked layout.
 */
function useInlineHeading(enabled: boolean, key: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [inline, setInline] = useState(false);
  useLayoutEffect(() => {
    const top = ref.current;
    if (!enabled || !top) {
      setInline(false);
      return;
    }
    const measure = () => {
      const title = top.querySelector("h1");
      const buttons = [
        ...top.querySelectorAll<HTMLElement>(".catalog-shortcuts > *"),
      ];
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (!title || !first || !last) return setInline(false);
      const range = document.createRange();
      range.selectNodeContents(title);
      const text = range.getBoundingClientRect().width;
      // One row: every button and separator shares the vertical centre of the first.
      const middle = (b: HTMLElement) => {
        const r = b.getBoundingClientRect();
        return r.top + r.height / 2;
      };
      const one = buttons.every((b) => Math.abs(middle(b) - middle(first)) < 2);
      const nav =
        last.getBoundingClientRect().right - first.getBoundingClientRect().left;
      const side = (top.clientWidth - nav) / 2 - HEADING_GAP;
      setInline(one && text <= side);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(top);
    return () => observer.disconnect();
  }, [enabled, key]);
  return [ref, inline] as const;
}
export function Dashboard({
  api,
  name,
  isAdmin,
  onCatalog,
  catalogView,
  onCatalogViewChange,
}: {
  api: ApiClient;
  name: string;
  isAdmin: boolean;
  onCatalog: (id?: string) => void;
  catalogView?: Preferences["catalogView"];
  onCatalogViewChange?: (view: Preferences["catalogView"]) => void;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [overview, catalogs] = await Promise.all([
        api.request("/api/v1/overview", overviewSchema, { signal }),
        api.request("/api/v1/catalogs", catalogsResponseSchema, { signal }),
      ]);
      return { overview, catalogs: catalogs.catalogs };
    },
    [api],
  );
  const { state, reload } = useResource(load, true);
  const can = useCan();
  const { t, formatDate } = useI18n();
  const modules = useOrganizationModules();
  const [filters, setFilters] = useState(filtersFromHash);
  // The diagram creation, shown in place of the list or the overview panels.
  const [creation, setCreation] = useState<{ parent?: ProcessParent } | null>(
    null,
  );
  const updateFilters = useCallback((value: ProcessFilters) => {
    const next = processHash(value);
    if (location.hash === next) return;
    // Replace the current search rather than adding one browser-history entry per keystroke.
    history.replaceState(history.state, "", next);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }, []);
  useEffect(() => {
    const listener = () => {
      setFilters(filtersFromHash());
      setCreation(null);
    };
    window.addEventListener("hashchange", listener);
    return () => window.removeEventListener("hashchange", listener);
  }, []);
  // On a catalog, the page heading is the catalog's name.
  const headingCatalog =
    state.status === "ready" && filters?.catalogId
      ? state.data.catalogs.find((c) => c.id === filters.catalogId)
      : undefined;
  const heading = headingCatalog
    ? headingCatalog.name
    : t("dashboard.welcome", { name });
  const headingRef = useHeadingFade(heading);
  const [topRef, inlineHeading] = useInlineHeading(
    Boolean(filters?.catalogId),
    `${heading}|${state.status === "ready" ? state.data.catalogs.length : 0}`,
  );
  function open(value: Record<string, string>) {
    location.hash = "#processes?" + new URLSearchParams(value).toString();
  }
  if (state.status === "loading")
    return (
      <div className="dashboard-page">
        <Loading />
      </div>
    );
  if (state.status === "error")
    return (
      <div className="dashboard-page">
        <ErrorNotice error={state.error} retry={reload} />
      </div>
    );
  const data = state.data.overview;
  const catalogs = state.data.catalogs;
  const catalogId = filters?.catalogId;
  const current = catalogId
    ? catalogs.find((c) => c.id === catalogId)
    : undefined;
  const canCreate = current
    ? mayCreateSome(current)
    : !catalogId && catalogs.some(mayCreateSome);
  // The indicators belong to the overview; a catalog takes their room.
  const showKpis = !catalogId;
  function rows(items: Process[], empty: string) {
    return !items.length ? (
      <Empty title={empty} />
    ) : (
      <ul className="dashboard-process-list">
        {items.map((p) => (
          <li key={p.id}>
            <a
              className="button dashboard-process"
              href={modelingHref(p.id, processHash({ catalogId: p.catalogId }))}
            >
              <span className="process-miniature">
                <FileText size={18} />
              </span>
              <span className="grow">
                <strong>{p.name}</strong>
                <small>
                  <Clock size={11} />
                  {formatDate(p.updatedAt, { dateStyle: "short" })}
                </small>
              </span>
              <span className={`badge status-${p.status}`}>
                {t(statusLabels[p.status])}
              </span>
              {p.favorite && <Star size={14} className="favorited" />}
              <ArrowRight size={14} />
            </a>
          </li>
        ))}
      </ul>
    );
  }
  const kpis: {
    value: number;
    label: string;
    filter: Record<string, string>;
  }[] = [
    // First, what waits for the reader's decision.
    ...(data.pendingCount > 0
      ? [
          {
            value: data.pendingCount,
            label: t("dashboard.kpi.pending"),
            filter: { pending: "true" },
          },
        ]
      : []),
    {
      value: data.activeCount,
      label: t("dashboard.kpi.active"),
      filter: { status: "active" },
    },
    {
      value: data.draftCount,
      label: t("dashboard.kpi.drafts"),
      filter: { status: "draft" },
    },
    {
      value: data.reviewCount,
      label: t("dashboard.kpi.review"),
      filter: { status: "review" },
    },
    {
      value: data.modifiedCount,
      label: t("dashboard.kpi.modified"),
      filter: { modified: "true" },
    },
    {
      value: data.ownedCount,
      label: t("dashboard.kpi.mine"),
      filter: { mine: "true" },
    },
    {
      value: data.favoriteCount,
      label: t("dashboard.kpi.favorites"),
      filter: { favorites: "true" },
    },
    {
      value: data.processCount,
      label: t("dashboard.kpi.total"),
      filter: {},
    },
  ];
  return (
    <div className="dashboard-page">
      <div
        className="dashboard-top"
        ref={topRef}
        data-inline={inlineHeading || undefined}
      >
        <h1 ref={headingRef}>{heading}</h1>
        <div
          className="stats-reveal"
          data-open={showKpis}
          inert={!showKpis}
          aria-hidden={!showKpis || undefined}
        >
          <div>
            <section className="stats" aria-label={t("dashboard.kpis")}>
              {kpis.map((kpi) => (
                <Button
                  className="stat"
                  key={kpi.label}
                  aria-label={t("dashboard.kpiValue", {
                    label: kpi.label,
                    value: kpi.value,
                  })}
                  onClick={() => open(kpi.filter)}
                >
                  <ArrowUpRight className="stat-arrow" size={14} />
                  <strong>{kpi.value}</strong>
                  <span>{kpi.label}</span>
                </Button>
              ))}
            </section>
          </div>
        </div>
        <nav className="catalog-shortcuts" aria-label={t("dashboard.catalogs")}>
          <Button
            aria-label={t("shell.overview")}
            title={t("shell.overview")}
            aria-pressed={!filters}
            onClick={() => {
              location.hash = "#home";
            }}
          >
            <LayoutGrid size={24} />
          </Button>
          <span className="control-separator" />
          {catalogs.map((c) => (
            <Button
              key={c.id}
              aria-label={t("dashboard.catalogShortcut", { name: c.name })}
              title={c.name}
              aria-pressed={filters?.catalogId === c.id}
              onClick={() => onCatalog(c.id)}
            >
              <CatalogIcon name={c.icon} />
            </Button>
          ))}
          {isAdmin && (
            <>
              <span className="control-separator" />
              <Button
                className="manage-shortcut"
                aria-label={t("dashboard.manageCatalogs")}
                title={t("dashboard.manageCatalogs")}
                onClick={() => onCatalog()}
              >
                <Settings size={24} />
              </Button>
            </>
          )}
          {canCreate && (
            <>
              {!isAdmin && <span className="control-separator" />}
              <Button
                className="manage-shortcut"
                aria-label={t("catalog.create.title")}
                title={t("catalog.create.title")}
                aria-pressed={Boolean(creation)}
                onClick={() => setCreation(creation ? null : {})}
              >
                <Plus size={24} />
              </Button>
            </>
          )}
        </nav>
      </div>
      {creation ? (
        <DiagramCreation
          key={catalogId ?? "overview"}
          api={api}
          catalogs={catalogs}
          initialCatalogId={creation.parent ? catalogId : current?.id}
          parent={creation.parent}
          onCancel={() => setCreation(null)}
          onSaved={(id) => {
            setCreation(null);
            location.hash = modelingHref(
              id,
              filters ? processHash(filters) : "#home",
              { edit: true },
            );
          }}
          onCreatedEntry={() => setCreation(null)}
        />
      ) : filters?.entry ? (
        // Record of a catalogue entry, in place of the list.
        <CatalogEntry
          key={filters.entry}
          api={api}
          id={filters.entry}
          returnTo={processHash({ ...filters, entry: undefined })}
        />
      ) : filters ? (
        <ProcessExplorer
          key={filters.catalogId ?? "all"}
          api={api}
          catalogs={catalogs}
          filters={filters}
          {...(canCreate
            ? {
                onCreate: (parent?: ProcessParent) =>
                  setCreation(parent ? { parent } : {}),
              }
            : {})}
          onFiltersChange={updateFilters}
          {...(catalogView ? { view: catalogView } : {})}
          {...(onCatalogViewChange
            ? { onViewChange: onCatalogViewChange }
            : {})}
        />
      ) : (
        <div className="dashboard-panels">
          {dashboardPanels(modules, can).map((panel) => (
            <Fragment key={panel.id}>{panel.render({ api })}</Fragment>
          ))}
          {data.pendingCount > 0 && (
            <section className="dashboard-panel">
              <header>
                <div>
                  <h2>{t("dashboard.pending")}</h2>
                  <p>{t("dashboard.pendingHint")}</p>
                </div>
                <Button
                  className="ghost"
                  onClick={() => open({ pending: "true" })}
                >
                  {t("dashboard.seeAll")}
                  <ArrowRight size={13} />
                </Button>
              </header>
              {rows(data.pending.slice(0, 5), "")}
            </section>
          )}
          <section className="dashboard-panel">
            <header>
              <div>
                <h2>{t("dashboard.favorites")}</h2>
                <p>{t("dashboard.favoritesHint")}</p>
              </div>
              <Button
                className="ghost"
                onClick={() => open({ favorites: "true" })}
              >
                {t("dashboard.seeAll")}
                <ArrowRight size={13} />
              </Button>
            </header>
            {rows(data.favorites.slice(0, 4), t("dashboard.noFavorite"))}
          </section>
          <section className="dashboard-panel">
            <header>
              <div>
                <h2>{t("dashboard.recent")}</h2>
                <p>{t("dashboard.recentHint")}</p>
              </div>
              <Button className="ghost" onClick={() => open({})}>
                {t("dashboard.seeAll")}
                <ArrowRight size={13} />
              </Button>
            </header>
            {rows(data.recent.slice(0, 5), t("dashboard.noRecent"))}
          </section>
        </div>
      )}
    </div>
  );
}
