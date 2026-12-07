import { useCallback, useMemo, useState } from "react";
import { Plus, Trash2, ArrowRight, Search } from "lucide-react";
import {
  catalogPageSchema,
  catalogDetailSchema,
  okSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import type { Catalog } from "@scalengi/contracts";
import { useResource, useMutation } from "../../shared/use-resource.js";
import {
  Button,
  Empty,
  Loading,
  ErrorNotice,
  InlineConfirm,
} from "../../shared/ui.js";
import { categoryPermissionLabels } from "./ceiling.js";
import { permissionLabels } from "../../shared/labels.js";
import { CatalogFields } from "./CatalogForm.js";
import { CatalogSettings, type CatalogSettingsTab } from "./CatalogSettings.js";
import { CatalogIcon } from "./icons.js";
export { CatalogIcon } from "./icons.js";
export { ProcessExplorer } from "./ProcessExplorer.js";
export { ProcessForm } from "./ProcessForm.js";
export type { ProcessParent } from "./ProcessForm.js";
export { DiagramCreation } from "./DiagramCreation.js";
export { CatalogEntry } from "./CatalogEntry.js";
export {
  processFiltersFromHash,
  processHash,
  modelingHref,
  entryHref,
} from "./process-navigation.js";
export type { ProcessFilters } from "./process-navigation.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { usePagedList } from "../../shared/data-table/use-paged-list.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  DetailPanel,
  ListWithDetail,
} from "../../shared/detail-panel/DetailPanel.js";
/**
 * The highest level among the catalogue and category rights. A
 * category right that goes beyond "View" names its level and how many categories it covers.
 */
function accessLabel(
  c: Pick<Catalog, "permission" | "categoryLevel" | "creatableCategoryIds">,
  t: ReturnType<typeof useI18n>["t"],
) {
  if (c.permission !== "view" || !c.categoryLevel) {
    return t(permissionLabels[c.permission]);
  }
  return t("catalog.list.levelInCategories", {
    level: t(categoryPermissionLabels[c.categoryLevel]),
    count: c.creatableCategoryIds.length,
  });
}

export function Catalogs({
  api,
  selected,
  onSelect,
  isAdmin,
}: {
  api: ApiClient;
  selected: string | null;
  onSelect: (id: string | null) => void;
  isAdmin: boolean;
}) {
  const { t } = useI18n();
  const fetchCatalogs = useCallback(
    async (query: URLSearchParams, signal?: AbortSignal) => {
      const page = await api.request(
        `/api/v1/catalogs/search?${query.toString()}`,
        catalogPageSchema,
        signal ? { signal } : {},
      );
      return { items: page.catalogs, total: page.total };
    },
    [api],
  );
  const list = usePagedList<Catalog>(fetchCatalogs);
  const reload = () => void list.reload();
  // A new catalog is edited in the page's panel, never in a dialog. An open
  // catalog takes the panel over.
  const [creating, setCreating] = useState(false);
  const open = (id: string | null) => {
    setCreating(false);
    onSelect(id);
  };
  const create = () => {
    onSelect(null);
    setCreating(true);
  };
  const columns = useMemo<ColumnDef<Catalog>[]>(
    () => [
      {
        id: "name",
        header: t("common.name"),
        accessorFn: (c) => c.name,
        size: 300,
        cell: ({ row: { original: c } }) => (
          <Button
            className="catalog-row-name"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(c.id);
            }}
            aria-pressed={selected === c.id}
          >
            <CatalogIcon name={c.icon} />
            <span>
              <strong>{c.name}</strong>
              <small>
                {t("catalog.processCount", { count: c.processCount })}
              </small>
            </span>
          </Button>
        ),
      },
      {
        id: "description",
        header: t("catalog.form.descriptionLabel"),
        accessorFn: (c) => c.description,
        size: 320,
        cell: ({ row: { original: c } }) =>
          c.description || <span className="cell-empty">—</span>,
      },
      {
        id: "access",
        header: t("catalog.list.access"),
        accessorFn: (c) => c.permission,
        meta: {
          filter: "select",
          label: (p) => t(permissionLabels[p as Catalog["permission"]]),
        },
        size: 170,
        cell: ({ row: { original: c } }) => (
          <span className="badge">{accessLabel(c, t)}</span>
        ),
      },
    ],
    [t, selected, onSelect],
  );
  return (
    <div className="admin-page">
      {/* Title, count, search and creation on one bar (owner request). */}
      <header
        className="admin-bar"
        role="toolbar"
        aria-label={t("catalog.list.search")}
        aria-describedby="catalog-admin-description"
      >
        <div className="admin-bar-title">
          <h1>{t("catalog.list.title")}</h1>
          <span className="muted" role="status">
            {t("catalog.list.count", { count: list.total })}
          </span>
          <p id="catalog-admin-description" className="sr-only">
            {t("catalog.list.description")}
          </p>
        </div>
        <label className="search-control">
          <Search size={16} />
          <input
            type="search"
            aria-label={t("catalog.list.search")}
            placeholder={`${t("catalog.list.search")}…`}
            maxLength={120}
            value={list.search}
            onChange={(e) => list.setSearch(e.target.value)}
          />
        </label>
        {isAdmin && (
          <Button className="primary" onClick={create}>
            <Plus size={15} />
            {t("catalog.list.create")}
          </Button>
        )}
      </header>
      {/* The list takes the whole width; a catalog, or the new one, opens on the right. */}
      <ListWithDetail
        detail={
          creating && !selected ? (
            <DetailPanel
              title={t("catalog.form.new")}
              onClose={() => setCreating(false)}
              className="catalog-panel"
            >
              <div className="catalog-settings">
                <p className="muted">{t("catalog.form.description")}</p>
                <CatalogFields
                  api={api}
                  onCancel={() => setCreating(false)}
                  onCreated={open}
                  onSaved={reload}
                />
              </div>
            </DetailPanel>
          ) : selected ? (
            <CatalogInspector
              key={selected}
              api={api}
              id={selected}
              onSaved={reload}
              onDeleted={() => {
                open(null);
                reload();
              }}
              onClose={() => open(null)}
            />
          ) : undefined
        }
      >
        <div className="catalog-table-wrap">
          {list.error !== null ? (
            <ErrorNotice error={list.error} retry={reload} />
          ) : (
            <DataTable
              caption={t("catalog.list.caption")}
              data={list.items}
              columns={columns}
              getRowId={(c) => c.id}
              activeId={selected ?? undefined}
              onOpen={(c) => open(c.id)}
              hasMore={list.hasMore}
              loading={list.loading}
              onLoadMore={() => void list.loadMore()}
              density="compact"
              empty={
                <Empty
                  title={
                    list.search
                      ? t("catalog.list.noResult")
                      : t("catalog.list.empty")
                  }
                >
                  {isAdmin && !list.search && (
                    <Button className="primary" onClick={create}>
                      <Plus size={15} />
                      {t("catalog.list.create")}
                    </Button>
                  )}
                </Empty>
              }
            />
          )}
        </div>
      </ListWithDetail>
    </div>
  );
}
function CatalogInspector({
  api,
  id,
  onSaved,
  onDeleted,
  onClose,
}: {
  api: ApiClient;
  id: string;
  onSaved: () => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(`/api/v1/catalogs/${id}`, catalogDetailSchema, { signal }),
    [api, id],
  );
  // A save reloads the catalog in place: the settings keep their tab and their notice.
  const { state, reload } = useResource(load, true);
  const { t } = useI18n();
  // Kept here: saving reloads the catalog, and the settings stay on the same tab.
  const [tab, setTab] = useState<CatalogSettingsTab>("general");
  const [accessCategory, setAccessCategory] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const removal = useMutation(onDeleted);
  if (state.status !== "ready")
    return (
      <DetailPanel title={t("catalog.list.title")} onClose={onClose}>
        {state.status === "loading" ? (
          <Loading />
        ) : (
          <ErrorNotice error={state.error} retry={reload} />
        )}
      </DetailPanel>
    );
  const data = state.data;
  const manage = data.catalog.permission === "manage";
  const used = data.catalog.processCount > 0;
  return (
    <DetailPanel
      title={data.catalog.name}
      heading={
        <>
          <CatalogIcon name={data.catalog.icon} />
          {data.catalog.name}
        </>
      }
      actions={
        <>
          <Button
            onClick={() => {
              location.hash = `#processes?catalogId=${id}`;
            }}
          >
            {t("catalog.list.openProcesses")}
            <ArrowRight size={14} />
          </Button>
          {manage && (
            <Button
              className="ghost icon-button"
              aria-label={t("catalog.list.deleteNamed", {
                name: data.catalog.name,
              })}
              title={
                used ? t("catalog.list.notEmpty") : t("catalog.list.delete")
              }
              disabled={used || deleting}
              onClick={() => setDeleting(true)}
            >
              <Trash2 size={15} />
            </Button>
          )}
        </>
      }
      onClose={onClose}
      className="catalog-panel"
    >
      {manage ? (
        <div className="catalog-settings">
          {deleting && (
            <InlineConfirm
              title={t("catalog.settings.deleteTitle", {
                name: data.catalog.name,
              })}
              description={t("catalog.list.deleteDescription")}
              onCancel={() => setDeleting(false)}
              busy={removal.busy}
              error={removal.error}
              onConfirm={() =>
                void removal.run(() =>
                  api.request(`/api/v1/catalogs/${id}`, okSchema, {
                    method: "DELETE",
                  }),
                )
              }
            />
          )}
          <CatalogSettings
            api={api}
            detail={data}
            tab={tab}
            onTabChange={setTab}
            accessCategory={accessCategory}
            onAccessCategoryChange={setAccessCategory}
            onSaved={() => {
              reload();
              onSaved();
            }}
          />
        </div>
      ) : (
        <div className="inspector-readonly">
          <p>{data.catalog.description || t("catalog.list.noDescription")}</p>
          <span className="badge">{accessLabel(data.catalog, t)}</span>
          <p className="muted">{t("catalog.list.managersOnly")}</p>
        </div>
      )}
    </DetailPanel>
  );
}
