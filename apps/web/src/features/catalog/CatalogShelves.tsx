// A catalog as rows of cards, one per category, scrolled sideways, and the
// sub-diagrams of a card unfolded in a band under its row. The cards show the name,
// the description and "Open"; a small line above the name gives the level.
// Hierarchy numbers (1.0, 1.1...), creation of a sub-diagram from a band or a
// list row, and the list as a numbered tree that unfolds or folds at once.
// "Open down to" a level, in both views, remembered on this device.
// The level choice sits on the catalog title line; a catalog without
// categories shows its cards wrapped, without a "No category" row.
import { Untranslated } from "../../shared/content-languages.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Plus,
} from "lucide-react";
import { maxDiagramDepth, type CatalogDetail } from "@scalengi/contracts";
import { Button } from "../../shared/ui.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { statusLabels } from "../../shared/labels.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  bandTitle,
  canHaveChildren,
  deepestLevel,
  foldedFrom,
  levelLabel,
  type Diagram,
  type Tree,
} from "../../shared/catalog-tree.js";
import { entryFrom, modelingHref } from "./process-navigation.js";
import { mayCreateIn } from "../../shared/catalog-rights.js";
import { useCan } from "../../shared/access.js";

type Shared = {
  detail: CatalogDetail;
  tree: Tree;
  returnTo: string;
  onOpen: () => void;
  /** Offered to people who may create diagrams in the catalog. */
  onCreateChild?: ((parent: Diagram) => void) | undefined;
  /** The person chose to read the levels without the category groups. */
  hideCategories?: boolean | undefined;
};

/** Name of a level: the catalog's own, otherwise "Niveau n". */
export function useLevel(labels: readonly string[]) {
  const { t } = useI18n();
  return (depth: number) =>
    levelLabel(labels, depth) ?? t("catalog.rows.level", { level: depth });
}

/** A diagram name preceded by its hierarchy number when the catalog shows them. */
export function NumberedName({
  number,
  children,
}: {
  number: string | null | undefined;
  children: ReactNode;
}) {
  return (
    <>
      {number && (
        <>
          <span className="process-number">{number}</span>{" "}
        </>
      )}
      <span className="process-name">{children}</span>
    </>
  );
}

type OpenLevel = number; // Infinity: everything unfolded.
/** Chosen level per view, kept in this browser. */
function useOpenLevel(view: "cards" | "list", fallback: OpenLevel) {
  const key = `scalengi.catalogOpenLevel.${view}`;
  const [level, setLevel] = useState<OpenLevel>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === "all") return Infinity;
      const value = Number(saved);
      return saved && Number.isInteger(value) && value >= 1 && value <= 5
        ? value
        : fallback;
    } catch {
      return fallback;
    }
  });
  const choose = (next: OpenLevel) => {
    setLevel(next);
    try {
      localStorage.setItem(key, next === Infinity ? "all" : String(next));
    } catch {
      // Private browsing: the choice lasts for the page only.
    }
  };
  return [level, choose] as const;
}

/** "Open down to: Level 1 · Level 2 · … · All". */
function OpenLevelBar({
  tree,
  labels,
  value,
  onChange,
}: {
  tree: Tree;
  labels: readonly string[];
  value: OpenLevel;
  onChange: (level: OpenLevel) => void;
}) {
  const { t } = useI18n();
  const level = useLevel(labels);
  const deepest = deepestLevel(tree);
  if (deepest < 2) return null;
  const options: OpenLevel[] = [
    ...Array.from({ length: deepest - 1 }, (_, i) => i + 1),
    Infinity,
  ];
  // A saved level deeper than this catalog reads as "All".
  const current = value >= deepest ? Infinity : value;
  return (
    <div
      className="open-level"
      role="group"
      aria-label={t("catalog.openLevel.label")}
    >
      <span className="muted" aria-hidden="true">
        {t("catalog.openLevel.label")}
      </span>
      <div className="view-toggle">
        {options.map((option) => (
          <Button
            key={option}
            aria-pressed={current === option}
            onClick={() => onChange(option)}
          >
            {option === Infinity ? t("catalog.openLevel.all") : level(option)}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** A catalog that has no category at all shows no "No category" heading. */
function withoutCategories(detail: CatalogDetail, hidden = false) {
  return hidden || detail.categories.length === 0;
}

export function CatalogShelves({
  detail,
  tree,
  returnTo,
  onOpen,
  onCreateChild,
  onSeeAll,
  heading,
  ...shared
}: Shared & {
  onSeeAll: (categoryId: string | null) => void;
  /** Catalog title, on the same line as the level choice. */
  heading: ReactNode;
}) {
  const { t } = useI18n();
  const [openLevel, setOpenLevel] = useOpenLevel("cards", 1);
  const flat = withoutCategories(detail, shared.hideCategories);
  // Categories hidden: every top diagram in one untitled band, in the rows' order.
  const rows = flat
    ? [
        {
          category: null,
          total: tree.rows.reduce((sum, row) => sum + row.total, 0),
          roots: tree.rows.flatMap((row) => row.roots),
        },
      ]
    : tree.rows;
  return (
    <>
      <div className="explorer-heading">
        {heading}
        <OpenLevelBar
          tree={tree}
          labels={detail.catalog.levelLabels}
          value={openLevel}
          onChange={setOpenLevel}
        />
      </div>
      <div
        // A new level opens the bands afresh; cards opened by hand reset with it.
        key={openLevel}
        className="catalog-rows"
        aria-label={t("catalog.rows.region")}
        role="region"
      >
        {rows.map((row) => (
          <CategoryRow
            key={row.category?.id ?? "none"}
            detail={detail}
            tree={tree}
            returnTo={returnTo}
            onOpen={onOpen}
            onCreateChild={onCreateChild}
            openLevel={openLevel}
            flat={flat}
            name={row.category?.name ?? t("catalog.rows.uncategorized")}
            total={row.total}
            diagrams={row.roots}
            {...(row.category
              ? { onSeeAll: () => onSeeAll(row.category!.id) }
              : {})}
          />
        ))}
      </div>
    </>
  );
}

/** Cards unfolded at first, those above the chosen level that have children. */
function initiallyOpen(tree: Tree, diagrams: Diagram[], openLevel: OpenLevel) {
  return new Set(
    diagrams
      .filter(
        (p) => tree.depthOf(p.id) < openLevel && tree.childrenOf(p.id).length,
      )
      .map((p) => p.id),
  );
}
function toggled(set: ReadonlySet<string>, id: string) {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}

function CategoryRow({
  name,
  total,
  diagrams,
  onSeeAll,
  openLevel,
  flat,
  ...shared
}: Shared & {
  name: string;
  total: number;
  diagrams: Diagram[];
  onSeeAll?: () => void;
  openLevel: OpenLevel;
  /** The only row of a catalog without categories, wrapped and untitled. */
  flat: boolean;
}) {
  const { t } = useI18n();
  const scroller = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(() =>
    initiallyOpen(shared.tree, diagrams, openLevel),
  );
  const scroll = (direction: 1 | -1) =>
    scroller.current?.scrollBy({
      left: direction * scroller.current.clientWidth * 0.8,
      behavior: "smooth",
    });
  // Scroll buttons only when the row overflows, each disabled at its end.
  const [edges, setEdges] = useState({ start: true, end: true });
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const update = () =>
      setEdges({
        start: element.scrollLeft <= 1,
        end:
          element.scrollLeft + element.clientWidth >= element.scrollWidth - 1,
      });
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [diagrams.length]);
  // Several bands may be open at once, stacked in the order of the cards.
  const opened = diagrams.filter((p) => open.has(p.id));
  const headingId = `catalog-row-${name.replace(/\W+/g, "-")}-${diagrams[0]?.id ?? "empty"}`;
  const overflows = !(edges.start && edges.end);
  // "See all" only adds something when the row hides diagrams: sub-diagrams or cards
  // beyond the edge. An empty row has nothing to show.
  const seeAll = onSeeAll && (total > diagrams.length || overflows);
  return (
    <section
      className={`catalog-row${flat ? " flat" : ""}`}
      {...(flat ? { "aria-label": name } : { "aria-labelledby": headingId })}
    >
      {!flat && (
        <header>
          <h3 id={headingId}>{name}</h3>
          <span className="muted">
            {t("catalog.processCount", { count: total })}
          </span>
          <span className="catalog-row-actions">
            {seeAll && (
              <Button
                className="ghost"
                onClick={onSeeAll}
                aria-label={t("catalog.rows.seeAllNamed", { name })}
              >
                <span className="catalog-row-see-all">
                  {t("catalog.rows.seeAll")}
                </span>
                <ArrowRight size={14} />
              </Button>
            )}
            {overflows && (
              <>
                <Button
                  aria-label={t("catalog.rows.previous", { name })}
                  disabled={edges.start}
                  onClick={() => scroll(-1)}
                >
                  <ChevronLeft size={16} />
                </Button>
                <Button
                  aria-label={t("catalog.rows.next", { name })}
                  disabled={edges.end}
                  onClick={() => scroll(1)}
                >
                  <ChevronRight size={16} />
                </Button>
              </>
            )}
          </span>
        </header>
      )}
      {diagrams.length ? (
        <div
          className={flat ? "catalog-row-grid" : "catalog-row-scroller"}
          ref={scroller}
          onWheel={(event) => {
            // Shift + wheel scrolls the row sideways, as in most file browsers.
            if (event.shiftKey && scroller.current && event.deltaY) {
              scroller.current.scrollLeft += event.deltaY;
            }
          }}
        >
          {diagrams.map((p) => (
            <DiagramCard
              key={p.id}
              diagram={p}
              {...shared}
              expanded={open.has(p.id)}
              onToggle={() => setOpen(toggled(open, p.id))}
            />
          ))}
        </div>
      ) : (
        <p className="muted catalog-row-empty">{t("catalog.rows.empty")}</p>
      )}
      {opened.map((p) => (
        <Band key={p.id} parent={p} openLevel={openLevel} {...shared} />
      ))}
    </section>
  );
}

function Band({
  parent,
  openLevel,
  ...shared
}: Shared & { parent: Diagram; openLevel: OpenLevel }) {
  const { t } = useI18n();
  const children = shared.tree.childrenOf(parent.id);
  const [open, setOpen] = useState(() =>
    initiallyOpen(shared.tree, children, openLevel),
  );
  const opened = children.filter((p) => open.has(p.id));
  const title =
    bandTitle(parent, shared.detail.catalog.childrenTitle) ??
    t("catalog.rows.band", { parent: parent.name });
  const { onCreateChild } = shared;
  return (
    <div className="catalog-band" role="group" aria-label={title}>
      <header>
        <h4>{title}</h4>
        {onCreateChild &&
          canHaveChildren(shared.tree, parent.id) &&
          mayCreateIn(shared.detail.catalog, parent.categoryId) && (
            <Button
              className="ghost"
              aria-label={t("catalog.rows.createChildOf", {
                name: parent.name,
              })}
              onClick={() => onCreateChild(parent)}
            >
              <Plus size={14} />
              {t("catalog.rows.createChild")}
            </Button>
          )}
      </header>
      <div className="catalog-row-scroller">
        {children.map((p) => (
          <DiagramCard
            key={p.id}
            diagram={p}
            {...shared}
            expanded={open.has(p.id)}
            onToggle={() => setOpen(toggled(open, p.id))}
          />
        ))}
      </div>
      {opened.map((p) => (
        <Band key={p.id} parent={p} openLevel={openLevel} {...shared} />
      ))}
    </div>
  );
}

function DiagramCard({
  diagram: p,
  detail,
  tree,
  returnTo,
  onOpen,
  expanded,
  onToggle,
  hideCategories,
}: Shared & { diagram: Diagram; expanded: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  const can = useCan();
  const level = useLevel(detail.catalog.levelLabels);
  const children = tree.childrenOf(p.id).length;
  const depth = tree.depthOf(p.id);
  const number = detail.catalog.showNumbering ? tree.numberOf(p.id) : null;
  // The level shows only where there is a hierarchy, or when the catalog names its levels.
  // Inside a category row, the first level is that row already.
  const inRow = depth === 1 && !hideCategories && detail.categories.length > 0;
  const showLevel =
    !inRow &&
    (children > 0 || depth > 1 || detail.catalog.levelLabels.length > 0);
  // An entry without a diagram (Classement) has no "Open" and the card is not
  // clickable; its record is reached by "Fiche", for people who may edit it.
  const record = entryFrom(returnTo, p.id);
  const canEdit =
    mayCreateIn(detail.catalog, p.categoryId) && can("process.edit");
  return (
    <article
      className={`process-card${children ? " has-children" : ""}${expanded ? " expanded" : ""}${p.hasDiagram ? "" : " no-diagram"}`}
      aria-labelledby={`process-card-${p.id}`}
    >
      <div className="process-card-body">
        {showLevel && (
          <small className="process-card-level">{level(depth)}</small>
        )}
        <h3 id={`process-card-${p.id}`}>
          <NumberedName number={number}>{p.name}</NumberedName>
          <Untranslated of={p} field="name" text={p.name} />
        </h3>
        <p className="muted">
          {p.description || t("catalog.list.noDescription")}
          <Untranslated of={p} field="description" text={p.description} />
        </p>
      </div>
      <div className="process-card-actions">
        {children > 0 && (
          <Button
            className="process-card-children"
            aria-expanded={expanded}
            aria-label={t(
              expanded
                ? "catalog.rows.hideChildren"
                : "catalog.rows.showChildren",
              { name: p.name },
            )}
            onClick={onToggle}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {t("catalog.rows.children", { count: children })}
          </Button>
        )}
        {p.hasDiagram ? (
          <a
            className="button primary"
            href={modelingHref(p.id, returnTo)}
            onClick={onOpen}
            aria-label={t("catalog.explorer.openNamed", { name: p.name })}
          >
            {t("catalog.explorer.open")} <ArrowRight size={14} />
          </a>
        ) : (
          canEdit && (
            <a
              className="button ghost"
              href={record}
              onClick={onOpen}
              aria-label={t("catalog.entry.recordOf", { name: p.name })}
            >
              {t("catalog.entry.record")}
            </a>
          )
        )}
      </div>
    </article>
  );
}

type ListRow =
  | { kind: "category"; id: string; name: string; count: number }
  | {
      kind: "diagram";
      id: string;
      diagram: Diagram;
      depth: number;
      children: number;
    };

/**
 * List mode: a numbered tree, rows grouped by category and sub-diagrams indented under
 * their parent. Every branch unfolds or folds at once from the bar above the table.
 */
export function CatalogTreeList({
  heading,
  ...props
}: Shared & { heading: ReactNode }) {
  const [openLevel, setOpenLevel] = useOpenLevel("list", Infinity);
  return (
    <div className="catalog-tree">
      <div className="explorer-heading">
        {heading}
        <OpenLevelBar
          tree={props.tree}
          labels={props.detail.catalog.levelLabels}
          value={openLevel}
          onChange={setOpenLevel}
        />
      </div>
      {/* A new level folds the tree afresh; rows opened by hand reset with it. */}
      <TreeTable key={openLevel} openLevel={openLevel} {...props} />
    </div>
  );
}

function TreeTable({
  detail,
  tree,
  returnTo,
  onOpen,
  onCreateChild,
  openLevel,
  hideCategories,
}: Shared & { openLevel: OpenLevel }) {
  const { t, formatDate } = useI18n();
  const level = useLevel(detail.catalog.levelLabels);
  const [closed, setClosed] = useState<ReadonlySet<string>>(() =>
    foldedFrom(tree, openLevel),
  );
  const toggle = (id: string) =>
    setClosed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const number = (id: string) =>
    detail.catalog.showNumbering ? tree.numberOf(id) : null;
  // As on the cards, the level shows only where there is a hierarchy or
  // when the catalog names its levels.
  const showLevels =
    deepestLevel(tree) > 1 || detail.catalog.levelLabels.length > 0;
  const rows = useMemo(() => {
    const out: ListRow[] = [];
    const walk = (p: Diagram, depth: number) => {
      const children = tree.childrenOf(p.id);
      out.push({
        kind: "diagram",
        id: p.id,
        diagram: p,
        depth,
        children: children.length,
      });
      if (!closed.has(p.id))
        for (const child of children) walk(child, depth + 1);
    };
    // Without categories, the diagrams start the tree, without a group row.
    const flat = withoutCategories(detail, hideCategories);
    for (const row of tree.rows) {
      const id = `category:${row.category?.id ?? "none"}`;
      if (flat) {
        for (const root of row.roots) walk(root, 1);
        continue;
      }
      out.push({
        kind: "category",
        id,
        name: row.category?.name ?? t("catalog.rows.uncategorized"),
        count: row.total,
      });
      if (!closed.has(id)) for (const root of row.roots) walk(root, 1);
    }
    return out;
  }, [tree, closed, t, detail, hideCategories]);
  const columns = useMemo<ColumnDef<ListRow>[]>(
    () => [
      {
        id: "name",
        header: t("catalog.tree.name"),
        enableSorting: false,
        size: 420,
        cell: ({ row: { original: r } }) =>
          r.kind === "category" ? (
            <Button
              className="catalog-tree-group"
              aria-expanded={!closed.has(r.id)}
              onClick={(event) => {
                event.stopPropagation();
                toggle(r.id);
              }}
            >
              {closed.has(r.id) ? (
                <ChevronRight size={14} />
              ) : (
                <ChevronDown size={14} />
              )}
              <strong>{r.name}</strong>
              <span className="catalog-tree-count">{r.count}</span>
            </Button>
          ) : (
            <span
              className="catalog-tree-name"
              style={{ paddingInlineStart: `${(r.depth - 1) * 22}px` }}
            >
              {r.children > 0 ? (
                <Button
                  className="ghost catalog-tree-toggle"
                  aria-expanded={!closed.has(r.id)}
                  aria-label={t(
                    closed.has(r.id)
                      ? "catalog.tree.expand"
                      : "catalog.tree.collapse",
                    { name: r.diagram.name },
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle(r.id);
                  }}
                >
                  {closed.has(r.id) ? (
                    <ChevronRight size={14} />
                  ) : (
                    <ChevronDown size={14} />
                  )}
                </Button>
              ) : (
                <span className="catalog-tree-spacer" />
              )}
              {r.diagram.hasDiagram ? (
                <a
                  href={modelingHref(r.diagram.id, returnTo)}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen();
                  }}
                >
                  <NumberedName number={number(r.diagram.id)}>
                    {r.diagram.name}
                  </NumberedName>
                </a>
              ) : (
                <span>
                  <NumberedName number={number(r.diagram.id)}>
                    {r.diagram.name}
                  </NumberedName>
                </span>
              )}
              {r.children > 0 && (
                <span className="catalog-tree-count">{r.children}</span>
              )}
            </span>
          ),
      },
      ...(showLevels
        ? [
            {
              id: "level",
              header: t("catalog.tree.level"),
              enableSorting: false,
              size: 170,
              cell: ({ row: { original: r } }) =>
                r.kind === "diagram" ? (
                  <span className="muted">{level(r.depth)}</span>
                ) : null,
            } satisfies ColumnDef<ListRow>,
          ]
        : []),
      {
        id: "status",
        header: t("catalog.tree.status"),
        enableSorting: false,
        size: 120,
        cell: ({ row: { original: r } }) =>
          r.kind === "diagram" && r.diagram.hasDiagram ? (
            <span className={`badge status-${r.diagram.status}`}>
              {t(statusLabels[r.diagram.status])}
            </span>
          ) : null,
      },
      {
        id: "updated",
        header: t("catalog.tree.updated"),
        enableSorting: false,
        size: 110,
        cell: ({ row: { original: r } }) =>
          r.kind === "diagram"
            ? formatDate(r.diagram.updatedAt, { dateStyle: "short" })
            : null,
      },
      {
        id: "actions",
        header: () => (
          <span className="sr-only">{t("catalog.tree.actions")}</span>
        ),
        enableSorting: false,
        size: 80,
        cell: ({ row: { original: r } }) =>
          r.kind === "diagram" ? (
            <span className="catalog-tree-actions">
              {onCreateChild && r.depth < maxDiagramDepth && (
                <Button
                  className="ghost catalog-tree-add"
                  aria-label={t("catalog.rows.createChildOf", {
                    name: r.diagram.name,
                  })}
                  title={t("catalog.rows.createChildOf", {
                    name: r.diagram.name,
                  })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCreateChild(r.diagram);
                  }}
                >
                  <Plus size={14} />
                </Button>
              )}
              <RecordLink
                href={entryFrom(returnTo, r.diagram.id)}
                name={r.diagram.name}
                onOpen={onOpen}
              />
            </span>
          ) : null,
      },
    ],
    [t, closed, returnTo, detail, onCreateChild, showLevels],
  );
  return (
    <DataTable<ListRow>
      caption={t("catalog.tree.caption")}
      data={rows}
      columns={columns}
      getRowId={(r) => r.id}
      onOpen={(r) => {
        if (r.kind === "category") toggle(r.id);
        else if (!r.diagram.hasDiagram) {
          if (r.children > 0) toggle(r.id);
        } else {
          onOpen();
          location.hash = modelingHref(r.diagram.id, returnTo);
        }
      }}
      hasMore={false}
      loading={false}
      onLoadMore={() => undefined}
      empty={t("catalog.explorer.empty")}
      rowClassName={(r) =>
        r.kind === "category"
          ? "catalog-tree-category"
          : `catalog-tree-row depth-${r.depth}`
      }
    />
  );
}

type FlatDiagram = Pick<
  Diagram,
  "id" | "name" | "status" | "updatedAt" | "hasDiagram" | "translations"
> & {
  parentName: string | null;
  categoryName: string | null;
  catalogName: string;
};

/** List mode of a search or a filter: every level flat, with the parent recalled. */
export function DiagramFlatList({
  processes,
  returnTo,
  onOpen,
  numberOf,
}: {
  processes: readonly FlatDiagram[];
  returnTo: string;
  onOpen: () => void;
  /** Hierarchy number of a diagram of the open catalog, if shown. */
  numberOf?: ((id: string) => string | null) | undefined;
}) {
  const { t, formatDate } = useI18n();
  // Only an entry with a diagram opens; every row reaches its record by "⋯".
  const hrefOf = useCallback(
    (p: FlatDiagram) => modelingHref(p.id, returnTo),
    [returnTo],
  );
  const columns = useMemo<ColumnDef<FlatDiagram>[]>(
    () => [
      {
        id: "name",
        header: t("catalog.tree.name"),
        accessorFn: (p) => p.name,
        size: 360,
        cell: ({ row: { original: p } }) => (
          <span className="catalog-tree-name">
            {p.hasDiagram ? (
              <a
                href={hrefOf(p)}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen();
                }}
              >
                <NumberedName number={numberOf?.(p.id)}>{p.name}</NumberedName>
              </a>
            ) : (
              <span>
                <NumberedName number={numberOf?.(p.id)}>{p.name}</NumberedName>
              </span>
            )}
            <Untranslated of={p} field="name" text={p.name} />
            {p.parentName && (
              <small className="muted">
                {t("catalog.rows.inParent", { name: p.parentName })}
              </small>
            )}
          </span>
        ),
      },
      {
        id: "category",
        header: t("catalog.tree.category"),
        accessorFn: (p) => p.categoryName ?? p.catalogName,
        size: 200,
        cell: ({ row: { original: p } }) => p.categoryName ?? p.catalogName,
      },
      {
        id: "status",
        header: t("catalog.tree.status"),
        accessorFn: (p) => p.status,
        meta: {
          filter: "select",
          label: (status) => t(statusLabels[status as FlatDiagram["status"]]),
        },
        size: 120,
        cell: ({ row: { original: p } }) =>
          p.hasDiagram ? (
            <span className={`badge status-${p.status}`}>
              {t(statusLabels[p.status])}
            </span>
          ) : null,
      },
      {
        id: "updated",
        header: t("catalog.tree.updated"),
        accessorFn: (p) => p.updatedAt,
        size: 120,
        cell: ({ row: { original: p } }) =>
          formatDate(p.updatedAt, { dateStyle: "short" }),
      },
      {
        id: "actions",
        header: () => (
          <span className="sr-only">{t("catalog.tree.actions")}</span>
        ),
        enableSorting: false,
        size: 56,
        cell: ({ row: { original: p } }) => (
          <RecordLink
            href={entryFrom(returnTo, p.id)}
            name={p.name}
            onOpen={onOpen}
          />
        ),
      },
    ],
    [t, formatDate, hrefOf, onOpen, numberOf, returnTo],
  );
  return (
    <DataTable<FlatDiagram>
      caption={t("catalog.tree.caption")}
      data={processes}
      columns={columns}
      getRowId={(p) => p.id}
      onOpen={(p) => {
        if (!p.hasDiagram) return;
        onOpen();
        location.hash = hrefOf(p);
      }}
      hasMore={false}
      loading={false}
      onLoadMore={() => undefined}
      empty={t("catalog.explorer.noMatch")}
    />
  );
}

/** The "⋯" of a list row, which leads to the entry's record. */
function RecordLink({
  href,
  name,
  onOpen,
}: {
  href: string;
  name: string;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  return (
    <a
      className="button ghost icon-button catalog-tree-record"
      href={href}
      aria-label={t("catalog.entry.recordOf", { name })}
      title={t("catalog.entry.record")}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      <Ellipsis size={14} />
    </a>
  );
}
