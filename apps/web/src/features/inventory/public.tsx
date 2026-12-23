import { useCallback, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  DatabaseZap,
  Link2,
  Lock,
  Plus,
  Settings2,
} from "lucide-react";
import {
  inventoriesSchema,
  inventoryObjectSchema,
  type InventoryDefinition,
} from "@scalengi/contracts";
import { AnchoredPopover } from "../../shared/AnchoredPopover.js";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Loading, Empty } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { InventoryList } from "./InventoryList.js";
import {
  inventoryHash,
  parseInventoryHash,
  type ListState,
} from "./list-state.js";
import { ObjectForm } from "./ObjectForm.js";

/** Whether the reader opens the inventory's own list. */
export const browsable = (d: InventoryDefinition) =>
  d.linksOnly !== true || d.access === "admin";

/**
 * Inventories page: the open inventory's list, with its object beside it.
 * Route: `#inventory/<id>[/<objectId>][?l=<list state>]`.
 */
export function Inventory({ api, hash }: { api: ApiClient; hash: string }) {
  const { t } = useI18n();
  const route = parseInventoryHash(hash);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/inventories", inventoriesSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load);
  const [creating, setCreating] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [total, setTotal] = useState<number>();
  // "Links only": the server answers its list to administrators alone.
  const inventories =
    state.status === "ready" ? state.data.inventories.filter(browsable) : [];
  const selected = route.inventoryId
    ? inventories.find((d) => d.id === route.inventoryId)
    : inventories[0];
  const canConfigure = state.status === "ready" && state.data.canEdit;
  // A restricted inventory shared read-only cannot be written.
  // An inventory fed by an OData feed is changed at the source only.
  // The server says whether the reader writes its objects (an
  // editing grant on a restricted inventory is enough, within the role ceiling).
  const canEdit = selected?.editable === true;
  const go = (objectId: string | undefined, list: ListState = route.state) => {
    if (selected) location.hash = inventoryHash(selected.id, objectId, list);
  };
  const close = () => {
    setCreating(false);
    go(undefined);
  };
  const changed = () => {
    close();
    setRefresh((n) => n + 1);
  };
  return (
    <div className="admin-page inventory-page">
      <header className="inventory-header">
        <div className="inventory-heading">
          <h1>{t("inventory.title")}</h1>
          {selected && (
            <InventorySwitcher
              inventories={inventories}
              selected={selected}
              total={total}
              onChoose={(id) => {
                setCreating(false);
                setTotal(undefined);
                location.hash = `#inventory/${id}`;
              }}
            />
          )}
          {selected?.restricted && (
            <span
              className="inventory-restricted"
              title={t("inventory.access.badge")}
            >
              <Lock size={12} aria-hidden="true" />
              {t("inventory.access.badge")}
            </span>
          )}
          {selected?.linksOnly && (
            <span
              className="inventory-restricted"
              title={t("inventory.access.modes.linksHint")}
            >
              <Link2 size={12} aria-hidden="true" />
              {t("inventory.access.modes.links")}
            </span>
          )}
          {selected?.fed && (
            <span
              className="inventory-restricted"
              title={t("inventory.source.fedBadgeHint")}
            >
              <DatabaseZap size={12} aria-hidden="true" />
              {t("inventory.source.fedBadge")}
            </span>
          )}
        </div>
        <div className="inventory-header-actions">
          {canConfigure && (
            <Button
              className="ghost"
              title={t("inventory.configureTitle")}
              onClick={() => {
                location.hash = selected
                  ? `#settings/metamodel?typeId=${selected.id}`
                  : "#settings/metamodel";
              }}
            >
              <Settings2 size={16} />
              {t("inventory.configure")}
            </Button>
          )}
          {selected && canEdit && (
            <Button
              className="primary"
              onClick={() => {
                go(undefined);
                setCreating(true);
              }}
            >
              <Plus size={16} />
              {t("inventory.list.newObject")}
            </Button>
          )}
        </div>
      </header>
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : selected ? (
        <div className="inventory-content">
          <InventoryList
            key={selected.id}
            api={api}
            inventory={selected}
            state={route.state}
            objectId={route.objectId}
            canEdit={canEdit}
            refreshKey={refresh}
            onTotal={setTotal}
            onState={(next) => {
              location.hash = inventoryHash(selected.id, route.objectId, next);
            }}
            onOpen={(item) => {
              setCreating(false);
              go(item.id);
            }}
          />
          {creating ? (
            <ObjectForm
              key="new"
              api={api}
              inventory={selected}
              canEdit={canEdit}
              onCancel={close}
              onSaved={changed}
            />
          ) : route.objectId ? (
            <ObjectDetail
              key={route.objectId}
              api={api}
              inventory={selected}
              objectId={route.objectId}
              canEdit={canEdit}
              onIndicatorsChanged={() => setRefresh((n) => n + 1)}
              close={close}
              saved={changed}
            />
          ) : null}
        </div>
      ) : (
        <Empty
          title={
            route.inventoryId
              ? t("inventory.unavailable")
              : t("inventory.empty")
          }
        >
          {route.inventoryId ? (
            <p>
              {canConfigure ? (
                <a href="#settings/metamodel">{t("inventory.configure")}</a>
              ) : (
                t("inventory.managedByAdmins")
              )}
            </p>
          ) : canConfigure ? (
            // An empty organization starts by creating its own first list.
            <>
              <p>{t("inventory.emptyHint")}</p>
              <p>
                <a className="button primary" href="#settings/metamodel?new">
                  <Plus size={16} aria-hidden="true" />
                  {t("inventory.createFirst")}
                </a>
              </p>
            </>
          ) : (
            <p>{t("inventory.managedByAdmins")}</p>
          )}
        </Empty>
      )}
    </div>
  );
}

/** The open inventory and its object count; a searchable menu switches to another one. */
function InventorySwitcher({
  inventories,
  selected,
  total,
  onChoose,
}: {
  inventories: readonly InventoryDefinition[];
  selected: InventoryDefinition;
  total: number | undefined;
  onChoose: (id: string) => void;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const found = inventories.filter((d) =>
    d.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="inventory-switcher"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("inventory.list.switchInventory")}
        onClick={() => setOpen(true)}
      >
        <span
          className="inventory-dot"
          style={{ background: selected.color }}
          aria-hidden
        />
        <strong>{selected.name}</strong>
        {total !== undefined && (
          <span className="badge">
            {t("inventory.list.count", { count: total })}
          </span>
        )}
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && (
        <AnchoredPopover
          anchor={anchor}
          title={t("inventory.list.switchInventory")}
          side="bottom-start"
          width={320}
          onClose={() => setOpen(false)}
        >
          <div className="inventory-switcher-menu">
            {inventories.length > 8 && (
              <input
                type="search"
                aria-label={t("inventory.list.searchInventories")}
                placeholder={t("inventory.list.searchInventories")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            <ul role="listbox" aria-label={t("inventory.list.switchInventory")}>
              {found.map((d) => (
                <li
                  key={d.id}
                  role="option"
                  aria-selected={d.id === selected.id}
                >
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setOpen(false);
                      onChoose(d.id);
                    }}
                  >
                    <span
                      className="inventory-dot"
                      style={{ background: d.color }}
                      aria-hidden
                    />
                    {d.name}
                    {d.id === selected.id && <Check size={14} aria-hidden />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

function ObjectDetail({
  api,
  inventory,
  objectId,
  canEdit,
  onIndicatorsChanged,
  close,
  saved,
}: {
  api: ApiClient;
  inventory: InventoryDefinition;
  objectId: string;
  canEdit: boolean;
  onIndicatorsChanged: () => void;
  close: () => void;
  saved: () => void;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const item = await api.request(
        `/api/v1/inventories/${inventory.id}/objects/${objectId}`,
        inventoryObjectSchema,
        { signal },
      );
      // Every field of a fed inventory comes from its OData feed.
      const locked = inventory.fed
        ? inventory.attributes.map((a) => a.key)
        : [];
      return { item, locked };
    },
    [api, inventory.id, inventory.fed, inventory.attributes, objectId],
  );
  const { state, reload } = useResource(load);
  return state.status === "loading" ? (
    <Loading />
  ) : state.status === "error" ? (
    <ErrorNotice error={state.error} retry={reload} />
  ) : (
    <ObjectForm
      key={state.data.item.version}
      api={api}
      inventory={inventory}
      item={state.data.item}
      locked={state.data.locked}
      canEdit={canEdit}
      onIndicatorsChanged={onIndicatorsChanged}
      onCancel={close}
      onSaved={saved}
    />
  );
}

export { DefinitionForm as InventoryDefinitionForm } from "./DefinitionForm.js";
export { RepositoryTransfer } from "./RepositoryTransfer.js";
