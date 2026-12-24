import { Untranslated } from "../../shared/content-languages.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Star,
  Plus,
  X,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  List,
  Boxes,
  Workflow,
} from "lucide-react";
import {
  catalogDetailSchema,
  processSearchResponseSchema,
} from "@scalengi/contracts";
import type { Catalog, Preferences } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useResource } from "../../shared/use-resource.js";
import { Button, Loading, ErrorNotice, Empty } from "../../shared/ui.js";
import { statusLabels } from "../../shared/labels.js";
import {
  CatalogShelves,
  CatalogTreeList,
  DiagramFlatList,
  NumberedName,
  useLevel,
} from "./CatalogShelves.js";
import type { ProcessParent } from "./ProcessForm.js";
import { CatalogObjects } from "./CatalogObjects.js";
import { useCan } from "../../shared/access.js";
import { useOrganizationModules } from "../../shared/modules.js";
import {
  buildTree,
  inHierarchyOrder,
  type Diagram,
  type Tree,
} from "../../shared/catalog-tree.js";
import type { CatalogDetail } from "@scalengi/contracts";
import { entryFrom, modelingHref, processHash } from "./process-navigation.js";
import type { ProcessFilters } from "./process-navigation.js";
import { useI18n } from "../../shared/i18n/public.js";
import { mayCreateSome } from "../../shared/catalog-rights.js";
// Only viewport offsets are retained here, scoped to the active account and organisation.
const positions = new Map<string, number>();
export function ProcessExplorer({
  api,
  catalogs,
  filters,
  onFiltersChange,
  view = "cards",
  onViewChange,
  onCreate,
}: {
  api: ApiClient;
  catalogs: Catalog[];
  filters: ProcessFilters;
  onFiltersChange: (filters: ProcessFilters) => void;
  /** Cards or list, remembered in the account preferences. */
  view?: Preferences["catalogView"];
  onViewChange?: (view: Preferences["catalogView"]) => void;
  /**
   * Opens the diagram creation in place of the list (the page owns it, so the
   * "+" of the catalog bar and the sub-diagram buttons lead to the same view).
   */
  onCreate?: (parent?: ProcessParent) => void;
}) {
  const { t } = useI18n();
  const canReadObjects = useCan()("inventory.read");
  const { inventory: inventoryModule } = useOrganizationModules();
  const [objects, setObjects] = useState(false);
  const [search, setSearch] = useState(filters.search ?? "");
  const section = useRef<HTMLElement>(null);
  const restored = useRef(false);
  const page = filters.page ?? 1;
  const status = filters.status ?? "";
  const categoryId = filters.categoryId ?? "";
  const favorites = filters.favorites ?? false;
  const mine = filters.mine ?? false;
  // Not a filter: the same diagrams, read by level without the category groups.
  const hideCategories = !categoryId && (filters.hideCategories ?? false);
  const returnTo = processHash({
    ...filters,
    search: search.trim(),
    page: search.trim() === (filters.search ?? "") ? page : 1,
  });
  const positionKey = `${api.userId}:${api.organizationId}:${returnTo}`;
  const rememberPosition = () => {
    if (positions.size >= 100) positions.delete(positions.keys().next().value!);
    positions.set(
      positionKey,
      section.current?.closest("main")?.scrollTop ?? 0,
    );
  };
  const applyFilters = useCallback(
    (patch: Partial<ProcessFilters>) => {
      onFiltersChange({ ...filters, search: search.trim(), page: 1, ...patch });
    },
    [filters, search, onFiltersChange],
  );
  useEffect(() => setSearch(filters.search ?? ""), [filters.search]);
  useEffect(() => {
    if (search.trim() === (filters.search ?? "")) return;
    const timer = setTimeout(
      () => applyFilters({ search: search.trim() }),
      300,
    );
    return () => clearTimeout(timer);
  }, [search, filters.search, applyFilters]);
  const parameters = new URLSearchParams({
    search: filters.search ?? "",
    page: String(page),
    limit: "24",
    favorites: String(favorites),
    mine: String(mine),
    modified: String(filters.modified ?? false),
    pending: String(filters.pending ?? false),
    ...(filters.catalogId ? { catalogId: filters.catalogId } : {}),
    ...(status ? { status } : {}),
    ...(categoryId ? { categoryId } : {}),
  }).toString();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes?${parameters}`,
        processSearchResponseSchema,
        { signal },
      ),
    [api, parameters],
  );
  const { state, reload: reloadSearch } = useResource(load);
  // Inside a catalog, the rows and the list come from the catalog detail
  // (categories in their order, every readable diagram with its parent).
  const loadDetail = useCallback(
    (signal: AbortSignal) =>
      filters.catalogId
        ? api.request(
            `/api/v1/catalogs/${filters.catalogId}`,
            catalogDetailSchema,
            { signal },
          )
        : Promise.resolve(null),
    [api, filters.catalogId],
  );
  const detail = useResource(loadDetail);
  const reload = () => {
    reloadSearch();
    detail.reload();
  };
  const create = (parent?: ProcessParent) => {
    rememberPosition();
    onCreate?.(parent);
  };
  useEffect(() => {
    if (restored.current || state.status !== "ready") return;
    restored.current = true;
    const main = section.current?.closest("main");
    const target = positions.get(positionKey) ?? 0;
    if (!main) return;
    main.scrollTop = target;
    if (main.scrollTop >= target) return;
    // Content above the list (overview tiles…) may still be loading and clamp the
    // position: apply it again as the page grows, until the person scrolls.
    const observer = new ResizeObserver(() => {
      main.scrollTop = target;
      if (main.scrollTop >= target) stop();
    });
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      main.removeEventListener("wheel", stop);
      main.removeEventListener("touchstart", stop);
      main.removeEventListener("keydown", stop);
    };
    const timer = setTimeout(stop, 3000);
    for (const child of main.children) observer.observe(child);
    main.addEventListener("wheel", stop, { passive: true });
    main.addEventListener("touchstart", stop, { passive: true });
    main.addEventListener("keydown", stop);
    return stop;
  }, [state.status, positionKey]);
  const catalogDetail =
    detail.state.status === "ready" ? detail.state.data : null;
  // The catalog read just now stands in for one the shortcut list does not know yet.
  const catalog =
    catalogs.find((c) => c.id === filters.catalogId) ??
    (catalogDetail?.catalog.id === filters.catalogId
      ? catalogDetail?.catalog
      : undefined);
  const canCreate = catalog
    ? mayCreateSome(catalog)
    : catalogs.some(mayCreateSome);
  const hasFilters = Boolean(
    search ||
    status ||
    categoryId ||
    favorites ||
    mine ||
    filters.modified ||
    filters.pending,
  );
  const tree = useMemo(
    () => (catalogDetail ? buildTree(catalogDetail) : null),
    [catalogDetail],
  );
  const numberOf =
    tree && catalogDetail?.catalog.showNumbering
      ? (id: string) => tree.numberOf(id) || null
      : undefined;
  const level = useLevel(catalogDetail?.catalog.levelLabels ?? []);
  // Rows (or the grouped list) when a catalog is open without any filter.
  const shelves = Boolean(catalog && catalogDetail && !hasFilters);
  // A category or a status inside a catalog lists the map in its reading
  // order, every match at once, rather than the most recently changed first.
  const ordered = useMemo(() => {
    if (!catalogDetail || !tree || filters.search || favorites || mine)
      return null;
    if (filters.modified || filters.pending || !(categoryId || status))
      return null;
    const categories = new Map(
      catalogDetail.categories.map((c) => [c.id, c.name]),
    );
    return inHierarchyOrder(tree, { categoryId, status }).map((p) => ({
      ...p,
      catalogName: catalogDetail.catalog.name,
      categoryName: (p.categoryId && categories.get(p.categoryId)) || null,
      parentName: (p.parentId && tree.byId.get(p.parentId)?.name) || null,
    }));
  }, [
    catalogDetail,
    tree,
    filters.search,
    filters.modified,
    filters.pending,
    favorites,
    mine,
    categoryId,
    status,
  ]);
  const results = ordered
    ? { processes: ordered, total: ordered.length, paged: false }
    : state.status === "ready"
      ? { ...state.data, paged: true }
      : null;
  // The catalog opens objects of some inventories to its members (ADR 0051).
  const listsObjects = Boolean(
    canReadObjects &&
    inventoryModule &&
    catalogDetail?.catalog.inventoryScopes?.some((s) => s.browsable),
  );
  const contents = listsObjects && (
    <div
      className="view-toggle catalog-contents"
      role="group"
      aria-label={t("catalog.objects.contents")}
    >
      <Button aria-pressed={!objects} onClick={() => setObjects(false)}>
        <Workflow size={16} />
        {t("catalog.objects.diagrams")}
      </Button>
      <Button aria-pressed={objects} onClick={() => setObjects(true)}>
        <Boxes size={16} />
        {t("catalog.objects.title")}
      </Button>
    </div>
  );
  if (contents && objects && filters.catalogId)
    return (
      <section
        ref={section}
        className="process-explorer"
        aria-label={t("catalog.explorer.region")}
      >
        {contents}
        <CatalogObjects api={api} catalogId={filters.catalogId} />
      </section>
    );
  return (
    <section
      ref={section}
      className="process-explorer"
      aria-label={t("catalog.explorer.region")}
    >
      {contents}
      <div className="explorer-toolbar">
        <form
          className="search-control"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            applyFilters({ search: search.trim() });
          }}
        >
          <Search size={16} />
          <input
            type="search"
            aria-label={t("catalog.explorer.search")}
            placeholder={t("catalog.explorer.searchPlaceholder")}
            maxLength={120}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button type="submit" aria-label={t("catalog.explorer.runSearch")}>
            <ArrowRight size={16} />
          </Button>
        </form>
        {catalogDetail && catalogDetail.categories.length > 0 && (
          <select
            aria-label={t("catalog.rows.categories")}
            value={hideCategories ? HIDDEN : categoryId}
            onChange={(e) =>
              applyFilters(
                e.target.value === HIDDEN
                  ? { categoryId: "", hideCategories: true }
                  : { categoryId: e.target.value, hideCategories: false },
              )
            }
          >
            <option value="">{t("catalog.explorer.allCategories")}</option>
            <option value={HIDDEN}>
              {t("catalog.explorer.hideCategories")}
            </option>
            {catalogDetail.categories.map((c) => (
              <option value={c.id} key={c.id}>
                {`${c.name} (${c.processCount})`}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label={t("catalog.explorer.status")}
          value={status}
          onChange={(e) => {
            applyFilters({ status: e.target.value });
          }}
        >
          <option value="">{t("catalog.explorer.allStatuses")}</option>
          {Object.entries(statusLabels).map(([id, label]) => (
            <option value={id} key={id}>
              {t(label)}
            </option>
          ))}
        </select>
        <Button
          aria-pressed={favorites}
          onClick={() => {
            applyFilters({ favorites: !favorites });
          }}
        >
          <Star size={16} />
          {t("catalog.explorer.favorites")}
        </Button>
        <Button
          aria-pressed={mine}
          onClick={() => {
            applyFilters({ mine: !mine });
          }}
        >
          {t("catalog.explorer.mine")}
        </Button>
        {filters.pending && (
          <Button
            aria-pressed
            onClick={() => {
              applyFilters({ pending: false });
            }}
          >
            {t("catalog.explorer.pending")}
          </Button>
        )}
        {hasFilters && (
          <Button
            className="ghost"
            onClick={() => {
              setSearch("");
              onFiltersChange({
                catalogId: filters.catalogId,
                hideCategories: filters.hideCategories,
              });
            }}
          >
            <X size={14} />
            {t("catalog.explorer.clear")}
          </Button>
        )}
        {onViewChange && (
          <div
            className="view-toggle"
            role="group"
            aria-label={t("catalog.view.label")}
          >
            <Button
              aria-pressed={view === "cards"}
              aria-label={t("catalog.view.cards")}
              title={t("catalog.view.cards")}
              onClick={() => onViewChange("cards")}
            >
              <LayoutGrid size={16} />
            </Button>
            <Button
              aria-pressed={view === "list"}
              aria-label={t("catalog.view.list")}
              title={t("catalog.view.list")}
              onClick={() => onViewChange("list")}
            >
              <List size={16} />
            </Button>
          </div>
        )}
      </div>
      {shelves && catalogDetail && tree ? (
        <CatalogContent
          detail={catalogDetail}
          tree={tree}
          view={view}
          returnTo={returnTo}
          onOpen={rememberPosition}
          onSeeAll={(id) =>
            applyFilters({ categoryId: id ?? "", hideCategories: false })
          }
          hideCategories={hideCategories}
          canCreate={canCreate}
          {...(canCreate && onCreate
            ? {
                onCreate: () => create(),
                onCreateChild: (parent: Diagram) =>
                  create({
                    id: parent.id,
                    name: parent.name,
                    level: level(tree.depthOf(parent.id) + 1),
                  }),
              }
            : {})}
        />
      ) : results ? (
        <>
          {/* Inside a catalog, the page heading already names it. */}
          <div className="explorer-heading">
            <div className="explorer-title">
              {!catalog && <h2>{t("catalog.explorer.all")}</h2>}
              <span className="muted">
                {t("catalog.processCount", { count: results.total })}
              </span>
            </div>
          </div>
          {!results.processes.length ? (
            <Empty
              title={
                hasFilters
                  ? t("catalog.explorer.noMatch")
                  : t("catalog.explorer.empty")
              }
            >
              <p>
                {hasFilters
                  ? t("catalog.explorer.noMatchHint")
                  : canCreate
                    ? t("catalog.explorer.emptyCreate")
                    : t("catalog.explorer.emptyRead")}
              </p>
            </Empty>
          ) : view === "list" ? (
            <DiagramFlatList
              processes={results.processes}
              returnTo={returnTo}
              onOpen={rememberPosition}
              numberOf={numberOf}
            />
          ) : (
            <div className="process-grid">
              {results.processes.map((p) => (
                // A card names the diagram and opens it, nothing else.
                // Management (metadata, deletion…) lives in the diagram record.
                <article
                  className="process-card"
                  key={p.id}
                  aria-labelledby={`process-card-${p.id}`}
                >
                  <div className="process-card-body">
                    {p.parentName && (
                      <small className="process-card-level">
                        {t("catalog.rows.inParent", { name: p.parentName })}
                      </small>
                    )}
                    <h3 id={`process-card-${p.id}`}>
                      <NumberedName number={numberOf?.(p.id)}>
                        {p.name}
                      </NumberedName>
                      <Untranslated of={p} field="name" text={p.name} />
                    </h3>
                    <p className="muted">
                      {p.description || t("catalog.list.noDescription")}
                      <Untranslated
                        of={p}
                        field="description"
                        text={p.description}
                      />
                    </p>
                  </div>
                  <div className="process-card-actions">
                    {p.hasDiagram ? (
                      <a
                        className="button primary"
                        href={modelingHref(p.id, returnTo)}
                        onClick={rememberPosition}
                        aria-label={t("catalog.explorer.openNamed", {
                          name: p.name,
                        })}
                      >
                        {t("catalog.explorer.open")} <ArrowRight size={14} />
                      </a>
                    ) : (
                      // An entry without a diagram opens on its record.
                      <a
                        className="button ghost"
                        href={entryFrom(returnTo, p.id)}
                        onClick={rememberPosition}
                        aria-label={t("catalog.entry.recordOf", {
                          name: p.name,
                        })}
                      >
                        {t("catalog.entry.record")}
                      </a>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
          {results.paged && (
            <div className="pagination">
              <span>
                {results.total
                  ? t("pagination.range", {
                      from: (page - 1) * 24 + 1,
                      to: Math.min(page * 24, results.total),
                      total: results.total,
                    })
                  : t("pagination.empty")}
              </span>
              <Button
                aria-label={t("pagination.previous")}
                disabled={page === 1}
                onClick={() => applyFilters({ page: page - 1 })}
              >
                <ChevronLeft size={16} />
              </Button>
              <Button
                aria-label={t("pagination.next")}
                disabled={page * 24 >= results.total}
                onClick={() => applyFilters({ page: page + 1 })}
              >
                <ChevronRight size={16} />
              </Button>
            </div>
          )}
        </>
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <Loading />
      )}
    </section>
  );
}

/** The category list's choice that hides the groups, apart from any category id. */
const HIDDEN = "categories:hidden";

function CatalogContent({
  detail,
  tree,
  view,
  returnTo,
  onOpen,
  onSeeAll,
  canCreate,
  onCreate,
  onCreateChild,
  hideCategories,
}: {
  detail: CatalogDetail;
  tree: Tree;
  view: Preferences["catalogView"];
  hideCategories: boolean;
  returnTo: string;
  onOpen: () => void;
  onSeeAll: (id: string | null) => void;
  canCreate: boolean;
  onCreate?: () => void;
  onCreateChild?: (parent: Diagram) => void;
}) {
  const { t } = useI18n();
  // Count on the left, the level choice (if any) on the right. The
  // catalog name is the page heading, no longer repeated here.
  const heading = (
    <div className="explorer-title">
      <span className="muted">
        {t("catalog.processCount", { count: detail.processes.length })}
      </span>
    </div>
  );
  return (
    <>
      {!detail.processes.length ? (
        <>
          <div className="explorer-heading">{heading}</div>
          <Empty title={t("catalog.explorer.empty")}>
            <p>
              {canCreate
                ? t("catalog.explorer.emptyCreate")
                : t("catalog.explorer.emptyRead")}
            </p>
            {onCreate && (
              <Button className="primary" onClick={onCreate}>
                <Plus size={16} />
                {t("catalog.create.title")}
              </Button>
            )}
          </Empty>
        </>
      ) : view === "list" ? (
        <CatalogTreeList
          heading={heading}
          detail={detail}
          tree={tree}
          returnTo={returnTo}
          onOpen={onOpen}
          onCreateChild={onCreateChild}
          hideCategories={hideCategories}
        />
      ) : (
        <CatalogShelves
          heading={heading}
          detail={detail}
          tree={tree}
          returnTo={returnTo}
          onOpen={onOpen}
          onSeeAll={onSeeAll}
          onCreateChild={onCreateChild}
          hideCategories={hideCategories}
        />
      )}
    </>
  );
}
