import { useCallback, useState } from "react";
import { idResponseSchema, inventoriesSchema } from "@scalengi/contracts";
import type { Catalog } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ErrorNotice, Form, Loading } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";

/**
 * Inventories this catalogue's diagrams may link to and show. "All" keeps
 * every inventory (the default); otherwise only the ticked ones are offered in the
 * diagram's link picker and shown on its elements. The API enforces it on linking.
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
  const [restricted, setRestricted] = useState(catalog.inventoryIds !== null);
  const [chosen, setChosen] = useState<readonly string[]>(
    catalog.inventoryIds ?? [],
  );
  const mutation = useMutation(onSaved);
  // Save and cancel appear once the choice differs from the saved one.
  const dirty =
    restricted !== (catalog.inventoryIds !== null) ||
    (restricted &&
      [...chosen].sort().join() !==
        [...(catalog.inventoryIds ?? [])].sort().join());
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const inventories = state.data.inventories;
  const toggle = (id: string) =>
    setChosen((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  return (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      label={t("common.save")}
      guard
      dirty={dirty}
      onDiscard={() => {
        setRestricted(catalog.inventoryIds !== null);
        setChosen(catalog.inventoryIds ?? []);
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
              inventoryIds: restricted
                ? chosen.filter((id) =>
                    inventories.some((inventory) => inventory.id === id),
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
          {inventories.map((inventory) => (
            <label key={inventory.id} className="level-preset">
              <input
                type="checkbox"
                checked={chosen.includes(inventory.id)}
                onChange={() => toggle(inventory.id)}
              />
              <span>
                <strong>{inventory.name}</strong>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </Form>
  );
}
