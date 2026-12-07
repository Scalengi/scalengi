import { useCallback, useRef, useState } from "react";
import { Bookmark } from "lucide-react";
import {
  inventoryListViewSchema,
  inventoryListViewsSchema,
  okSchema,
  type InventoryListView,
} from "@scalengi/contracts";
import { AnchoredPopover } from "../../shared/AnchoredPopover.js";
import type { ApiClient } from "../../shared/api.js";
import { useCan } from "../../shared/access.js";
import { Button, ErrorNotice, Field } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { readListState, settingsOf, type ListState } from "./list-state.js";

/**
 * Saved list views: the user's own and those shared with the organization.
 * Sharing needs `inventory.configure`; only the owner of a view changes it.
 */
export function ListViews({
  api,
  inventoryId,
  state,
  onOpen,
}: {
  api: ApiClient;
  inventoryId: string;
  state: ListState;
  onOpen: (state: ListState) => void;
}) {
  const { t } = useI18n();
  const canShare = useCan()("inventory.configure");
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/inventories/${inventoryId}/list-views`,
        inventoryListViewsSchema,
        { signal },
      ),
    [api, inventoryId],
  );
  const { state: views, reload } = useResource(load);
  const anchor = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState<"save" | "copy" | null>(null);
  const list = views.status === "ready" ? views.data.views : [];
  const current = list.find((v) => v.id === state.viewId);
  const changed =
    current !== undefined &&
    JSON.stringify(settingsOf(readListState(current.settings))) !==
      JSON.stringify(settingsOf(state));
  const remove = useMutation(() => {
    onOpen(readListState({}));
    reload();
  });
  const open = (id: string) => {
    if (!id) return onOpen({ ...readListState({}), search: state.search });
    const view = list.find((v) => v.id === id);
    if (view)
      onOpen({
        ...readListState(view.settings),
        search: state.search,
        viewId: view.id,
      });
  };
  const group = (owned: boolean) => list.filter((v) => v.owned === owned);
  return (
    <div className="list-views">
      <select
        aria-label={t("inventory.list.view")}
        value={current?.id ?? ""}
        onChange={(e) => open(e.target.value)}
      >
        <option value="">{t("inventory.list.allObjects")}</option>
        {group(true).length > 0 && (
          <optgroup label={t("inventory.list.myViews")}>
            {group(true).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.visibility === "organization"
                  ? ` · ${t("inventory.list.shared")}`
                  : ""}
              </option>
            ))}
          </optgroup>
        )}
        {group(false).length > 0 && (
          <optgroup label={t("inventory.list.sharedViews")}>
            {group(false).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {changed && <span className="badge">{t("inventory.list.modified")}</span>}
      <button
        type="button"
        ref={anchor}
        className="ghost"
        aria-expanded={saving !== null}
        onClick={() => setSaving(current?.owned ? "save" : "copy")}
      >
        <Bookmark size={16} />
        {current?.owned && changed
          ? t("inventory.list.saveView")
          : t("inventory.list.saveAsView")}
      </button>
      {current?.owned && (
        <Button
          className="ghost"
          disabled={remove.busy}
          onClick={() =>
            void remove.run(() =>
              api.request(
                `/api/v1/inventories/${inventoryId}/list-views/${current.id}`,
                okSchema,
                {
                  method: "DELETE",
                  body: { expectedVersion: current.version },
                },
              ),
            )
          }
        >
          {t("inventory.list.deleteView")}
        </Button>
      )}
      {remove.error !== null && remove.error !== undefined && (
        <ErrorNotice error={remove.error} />
      )}
      {saving && (
        <AnchoredPopover
          anchor={anchor}
          title={
            saving === "save"
              ? t("inventory.list.saveView")
              : t("inventory.list.saveAsView")
          }
          side="bottom-start"
          width={340}
          onClose={() => setSaving(null)}
        >
          <SaveView
            api={api}
            inventoryId={inventoryId}
            state={state}
            view={saving === "save" ? current : undefined}
            canShare={canShare}
            onSaved={(view) => {
              setSaving(null);
              reload();
              onOpen({ ...state, viewId: view.id });
            }}
          />
        </AnchoredPopover>
      )}
    </div>
  );
}

function SaveView({
  api,
  inventoryId,
  state,
  view,
  canShare,
  onSaved,
}: {
  api: ApiClient;
  inventoryId: string;
  state: ListState;
  view: InventoryListView | undefined;
  canShare: boolean;
  onSaved: (view: InventoryListView) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(view?.name ?? "");
  const [shared, setShared] = useState(view?.visibility === "organization");
  const saved = useRef<InventoryListView | null>(null);
  const mutation = useMutation(() => {
    if (saved.current) onSaved(saved.current);
  });
  return (
    <form
      className="save-view"
      onSubmit={(e) => {
        e.preventDefault();
        void mutation.run(async () => {
          saved.current = await api.request(
            `/api/v1/inventories/${inventoryId}/list-views/${view?.id ?? crypto.randomUUID()}`,
            inventoryListViewSchema,
            {
              method: "PUT",
              body: {
                name: name.trim(),
                visibility: shared && canShare ? "organization" : "private",
                settings: settingsOf(state),
                expectedVersion: view?.version ?? null,
              },
            },
          );
        });
      }}
    >
      <Field label={t("inventory.list.viewName")}>
        <input
          value={name}
          maxLength={120}
          required
          onChange={(e) => setName(e.target.value)}
          data-autofocus
        />
      </Field>
      {canShare && (
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={shared}
            onChange={(e) => setShared(e.target.checked)}
          />
          {t("inventory.list.shareView")}
        </label>
      )}
      {mutation.error !== null && mutation.error !== undefined && (
        <ErrorNotice error={mutation.error} />
      )}
      <Button
        type="submit"
        className="primary"
        disabled={mutation.busy || !name.trim()}
      >
        {t("common.save")}
      </Button>
    </form>
  );
}
