import { useCallback, useState } from "react";
import {
  idResponseSchema,
  inventoriesSchema,
  inventoryListViewsSchema,
} from "@scalengi/contracts";
import type {
  Catalog,
  CatalogInventoryScope,
  InventoryDefinition,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ErrorNotice, Field, Form, Loading } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";

/**
 * Inventories this catalogue's diagrams may link to and show. "All" keeps
 * every inventory (the default); otherwise only the ticked ones are offered in the
 * diagram's link picker and shown on its elements. Each one is whole or narrowed to a
 * shared list view, and may be listed to the catalogue's members (ADR 0051). The API
 * enforces it on linking.
 */
export function CatalogInventories({
  api,
  catalog,
  onSaved,
}: {
  api: ApiClient;
  catalog: Catalog;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/inventories", inventoriesSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load);
  const [restricted, setRestricted] = useState(
    catalog.inventoryScopes !== null,
  );
  const [chosen, setChosen] = useState<readonly CatalogInventoryScope[]>(
    catalog.inventoryScopes ?? [],
  );
  const mutation = useMutation(onSaved);
  // Save and cancel appear once the choice differs from the saved one.
  const dirty =
    restricted !== (catalog.inventoryScopes !== null) ||
    (restricted && signature(chosen) !== signature(catalog.inventoryScopes));
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const inventories = state.data.inventories;
  const toggle = (id: string) =>
    setChosen((current) =>
      current.some((s) => s.inventoryId === id)
        ? current.filter((s) => s.inventoryId !== id)
        : [...current, { inventoryId: id, listViewId: null, browsable: false }],
    );
  const change = (scope: CatalogInventoryScope) =>
    setChosen((current) =>
      current.map((s) => (s.inventoryId === scope.inventoryId ? scope : s)),
    );
  return (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      label={t("common.save")}
      guard
      dirty={dirty}
      onDiscard={() => {
        setRestricted(catalog.inventoryScopes !== null);
        setChosen(catalog.inventoryScopes ?? []);
      }}
      className="catalog-fields"
      onSubmit={(e) => {
        e.preventDefault();
        void mutation.run(() =>
          api.request(`/api/v1/catalogs/${catalog.id}`, idResponseSchema, {
            method: "PUT",
            body: {
              name: catalog.name,
              description: catalog.description,
              icon: catalog.icon,
              libraryKeys: catalog.libraryKeys,
              levelLabels: catalog.levelLabels,
              childrenTitle: catalog.childrenTitle,
              showNumbering: catalog.showNumbering,
              version: catalog.version,
              // Ids of deleted inventories are dropped on save.
              inventoryScopes: restricted
                ? chosen.filter((scope) =>
                    inventories.some((i) => i.id === scope.inventoryId),
                  )
                : null,
            },
          }),
        );
      }}
    >
      <p className="muted">{t("catalog.settings.inventoriesIntro")}</p>
      <fieldset className="level-presets">
        <legend>{t("catalog.settings.inventoriesScope")}</legend>
        {([false, true] as const).map((only) => (
          <label key={String(only)} className="level-preset">
            <input
              type="radio"
              name="inventoryScope"
              checked={restricted === only}
              onChange={() => setRestricted(only)}
            />
            <span>
              <strong>
                {t(
                  only
                    ? "catalog.settings.inventoriesSome"
                    : "catalog.settings.inventoriesAll",
                )}
              </strong>
              <small>
                {t(
                  only
                    ? "catalog.settings.inventoriesSomeHint"
                    : "catalog.settings.inventoriesAllHint",
                )}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      {restricted && (
        <fieldset className="level-presets">
          <legend>{t("catalog.settings.inventoriesAllowed")}</legend>
          {inventories.length === 0 && (
            <p className="muted">{t("catalog.settings.inventoriesNone")}</p>
          )}
          {inventories.map((inventory) => {
            const scope = chosen.find((s) => s.inventoryId === inventory.id);
            return (
              <div key={inventory.id} className="inventory-scope">
                <label className="level-preset">
                  <input
                    type="checkbox"
                    checked={scope !== undefined}
                    onChange={() => toggle(inventory.id)}
                  />
                  <span>
                    <strong>{inventory.name}</strong>
                  </span>
                </label>
                {scope && (
                  <InventoryScope
                    api={api}
                    inventory={inventory}
                    scope={scope}
                    onChange={change}
                  />
                )}
              </div>
            );
          })}
        </fieldset>
      )}
    </Form>
  );
}

const signature = (scopes: readonly CatalogInventoryScope[] | null) =>
  (scopes ?? [])
    .map((s) => `${s.inventoryId} ${s.listViewId ?? ""} ${s.browsable}`)
    .sort()
    .join();

/** What the catalogue takes of one inventory: a shared list view, and who lists it. */
function InventoryScope({
  api,
  inventory,
  scope,
  onChange,
}: {
  api: ApiClient;
  inventory: InventoryDefinition;
  scope: CatalogInventoryScope;
  onChange: (scope: CatalogInventoryScope) => void;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/inventories/${inventory.id}/list-views`,
        inventoryListViewsSchema,
        { signal },
      ),
    [api, inventory.id],
  );
  // Without the right to open the inventory, its views cannot be chosen: the saved
  // choice stays.
  const { state } = useResource(load);
  const views =
    state.status === "ready"
      ? state.data.views.filter((v) => v.visibility === "organization")
      : [];
  const known = views.some((v) => v.id === scope.listViewId);
  // Listing a "links only" inventory is for administrators to decide.
  const reserved = inventory.linksOnly === true && inventory.access !== "admin";
  return (
    <div className="inventory-scope-options">
      <Field
        label={t("catalog.settings.inventoryScopeOf", { name: inventory.name })}
      >
        <select
          value={scope.listViewId ?? ""}
          disabled={state.status !== "ready"}
          onChange={(e) =>
            onChange({ ...scope, listViewId: e.target.value || null })
          }
        >
          <option value="">{t("catalog.settings.inventoryWhole")}</option>
          {scope.listViewId && !known && (
            <option value={scope.listViewId}>
              {t(
                state.status === "ready"
                  ? "catalog.settings.inventoryViewMissing"
                  : "catalog.settings.inventoryViewKept",
              )}
            </option>
          )}
          {views.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </Field>
      {state.status === "ready" && views.length === 0 && (
        <small className="muted">{t("catalog.settings.inventoryNoView")}</small>
      )}
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={scope.browsable}
          disabled={reserved && !scope.browsable}
          onChange={(e) => onChange({ ...scope, browsable: e.target.checked })}
        />
        {t("catalog.settings.inventoryBrowsable")}
      </label>
      {reserved && (
        <small className="muted">
          {t("catalog.settings.inventoryBrowsableReserved")}
        </small>
      )}
    </div>
  );
}
