import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { Search } from "lucide-react";
import {
  catalogInventoryObjectsSchema,
  processLinkScopesSchema,
  type ProcessLink,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { usePagedList } from "../../shared/data-table/use-paged-list.js";
import {
  DetailPanel,
  ListWithDetail,
} from "../../shared/detail-panel/DetailPanel.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Empty, ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
const InventoryObjectStack = lazy(() =>
  import("../modeling/public.js").then((module) => ({
    default: module.InventoryObjectStack,
  })),
);

type CatalogObject = ProcessLink & { id: string };

/**
 * Inventory objects the catalog opens to its members (ADR 0051): the ones its scopes let
 * through, read only, without the Inventories area.
 */
export function CatalogObjects({
  api,
  catalogId,
}: {
  api: ApiClient;
  catalogId: string;
}) {
  const { t } = useI18n();
  const [scope, setScope] = useState("");
  const [open, setOpen] = useState<CatalogObject | null>(null);
  const base = `/api/v1/catalogs/${catalogId}`;
  const loadScopes = useCallback(
    (signal: AbortSignal) =>
      api.request(`${base}/inventory-scopes`, processLinkScopesSchema, {
        signal,
      }),
    [api, base],
  );
  const { state } = useResource(loadScopes);
  const scopes = state.status === "ready" ? state.data.scopes : [];
  const fetchObjects = useCallback(
    async (query: URLSearchParams, signal?: AbortSignal) => {
      if (scope) query.set("scopeId", scope);
      const page = await api.request(
        `${base}/inventory-objects?${query}`,
        catalogInventoryObjectsSchema,
        signal ? { signal } : {},
      );
      return {
        items: page.targets.map((target) => ({
          ...target,
          id: target.targetId,
        })),
        total: page.total,
      };
    },
    [api, base, scope],
  );
  const list = usePagedList<CatalogObject>(fetchObjects);
  const columns = useMemo<ColumnDef<CatalogObject>[]>(
    () => [
      {
        id: "name",
        header: t("common.name"),
        accessorFn: (o) => o.label,
        size: 360,
        cell: ({ row: { original: o } }) => <strong>{o.label}</strong>,
      },
      {
        id: "inventory",
        header: t("catalog.objects.inventory"),
        accessorFn: (o) => o.inventoryName ?? "",
        size: 240,
      },
    ],
    [t],
  );
  return (
    <section aria-label={t("catalog.objects.title")}>
      <div className="explorer-toolbar">
        <label className="search-control">
          <Search size={16} />
          <input
            type="search"
            aria-label={t("catalog.objects.search")}
            placeholder={t("catalog.objects.search")}
            maxLength={120}
            value={list.search}
            onChange={(e) => list.setSearch(e.target.value)}
          />
        </label>
        {scopes.length > 1 && (
          <select
            aria-label={t("catalog.objects.inventory")}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">{t("catalog.objects.allInventories")}</option>
            {scopes.map((s) => (
              <option key={s.id} value={s.id}>
                {`${s.name} (${s.count})`}
              </option>
            ))}
          </select>
        )}
        <span className="muted" role="status">
          {t("catalog.objects.count", { count: list.total })}
        </span>
      </div>
      <ListWithDetail
        detail={
          open ? (
            <DetailPanel
              title={open.label}
              heading={open.inventoryName ?? open.label}
              className="catalog-object-panel"
              onClose={() => setOpen(null)}
            >
              <Suspense fallback={<Loading />}>
                <InventoryObjectStack
                  key={open.id}
                  api={api}
                  elementLabel={t("catalog.objects.title")}
                  initial={{
                    inventoryId: open.inventoryId ?? "",
                    objectId: open.id,
                    label: open.label,
                  }}
                  onClose={() => setOpen(null)}
                />
              </Suspense>
            </DetailPanel>
          ) : undefined
        }
      >
        {list.error !== null ? (
          <ErrorNotice error={list.error} retry={() => void list.reload()} />
        ) : (
          <DataTable
            caption={t("catalog.objects.title")}
            data={list.items}
            columns={columns}
            getRowId={(o) => o.id}
            activeId={open?.id}
            onOpen={setOpen}
            hasMore={list.hasMore}
            loading={list.loading}
            onLoadMore={() => void list.loadMore()}
            density="compact"
            empty={<Empty title={t("catalog.objects.empty")} />}
          />
        )}
      </ListWithDetail>
    </section>
  );
}
