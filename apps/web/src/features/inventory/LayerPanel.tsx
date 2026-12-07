import { useRef, useState } from "react";
import { Layers3, Trash2 } from "lucide-react";
import {
  inventoryLayersSchema,
  type InventoryDefinition,
  type InventoryLayer,
  type InventoryLayers,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button, Field, Form, InlineConfirm } from "../../shared/ui.js";
import { DetailPanel } from "../../shared/detail-panel/DetailPanel.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";

type LayerType = Pick<InventoryDefinition, "id" | "name" | "color">;

/**
 * One layer of the organization's metamodel in the page's panel: its
 * name, its position on the map and its types, saved together; a new layer is edited
 * the same way. Every request sends the version it read, the next one the version it
 * got back.
 */
export function LayerPanel({
  api,
  layers,
  layer,
  definitions,
  onSaved,
  onDeleted,
  onClose,
}: {
  api: ApiClient;
  layers: InventoryLayers;
  /** The layer shown, or null for a new one. */
  layer: InventoryLayer | null;
  definitions: readonly LayerType[];
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const index = layer ? layers.layers.findIndex((l) => l.id === layer.id) : -1;
  const count = layers.layers.length + (layer ? 0 : 1);
  const [label, setLabel] = useState(layer?.label ?? "");
  const [position, setPosition] = useState(index < 0 ? count - 1 : index);
  const [typeIds, setTypeIds] = useState<ReadonlySet<string>>(
    () => new Set(layer?.typeIds ?? []),
  );
  const [deleting, setDeleting] = useState(false);
  // Save and cancel appear once the layer differs from the saved one.
  const dirty =
    label !== (layer?.label ?? "") ||
    (layer !== null && position !== index) ||
    [...typeIds].sort().join() !== [...(layer?.typeIds ?? [])].sort().join();
  const savedId = useRef(layer?.id ?? "");
  const save = useMutation(() => onSaved(savedId.current));
  const removal = useMutation(onDeleted);
  const editable = layers.canEdit;
  const layerOf = (id: string) =>
    layers.layers.find((l) => l.typeIds.includes(id));
  const toggle = (id: string, on: boolean) =>
    setTypeIds((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const submit = () =>
    void save.run(async () => {
      const id = layer?.id ?? crypto.randomUUID();
      let version = layers.version;
      for (const { path, body } of layerRequests(layers, definitions, {
        id,
        label: label.trim(),
        position,
        typeIds,
      })) {
        const answer = await api.request(path, inventoryLayersSchema, {
          method: "PUT",
          body: { ...body, expectedVersion: version },
        });
        version = answer.version;
      }
      savedId.current = id;
    });
  const title = layer?.label ?? t("inventory.metamodel.newLayer");
  return (
    <DetailPanel
      title={title}
      heading={
        <>
          <Layers3 size={16} aria-hidden="true" />
          {title}
        </>
      }
      actions={
        layer && editable ? (
          <Button
            className="ghost icon-button"
            aria-label={t("inventory.metamodel.deleteLayer", {
              name: layer.label,
            })}
            title={t("inventory.metamodel.deleteLayer", { name: layer.label })}
            disabled={deleting || save.busy}
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={14} />
          </Button>
        ) : undefined
      }
      onClose={onClose}
      className="metamodel-panel metamodel-form-panel"
    >
      {deleting && layer && (
        <InlineConfirm
          title={t("inventory.metamodel.deleteLayer", { name: layer.label })}
          description={t("inventory.metamodel.deleteLayerDescription")}
          busy={removal.busy}
          error={removal.error}
          onCancel={() => setDeleting(false)}
          onConfirm={() =>
            void removal.run(() =>
              api.request(
                `/api/v1/inventory/layers/${layer.id}`,
                inventoryLayersSchema,
                {
                  method: "DELETE",
                  body: { expectedVersion: layers.version },
                },
              ),
            )
          }
        />
      )}
      <Form
        busy={save.busy}
        error={save.error}
        readOnly={!editable}
        label={
          layer ? t("common.save") : t("inventory.metamodel.createLayerSubmit")
        }
        onCancel={onClose}
        guard
        dirty={dirty}
        className="metamodel-layer-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t("common.name")}>
          <input
            autoFocus={!layer}
            required
            maxLength={120}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </Field>
        <Field label={t("inventory.metamodel.layerPosition")}>
          <select
            value={position}
            onChange={(event) => setPosition(Number(event.target.value))}
          >
            {Array.from({ length: count }, (_, i) => (
              <option key={i} value={i}>
                {t("inventory.metamodel.positionOf", {
                  position: i + 1,
                  count,
                })}
              </option>
            ))}
          </select>
        </Field>
        <fieldset className="metamodel-layer-types">
          <legend>{t("inventory.metamodel.layerTypesLegend")}</legend>
          <p className="muted">{t("inventory.metamodel.layersHint")}</p>
          {definitions.length ? (
            <ul>
              {definitions.map((type) => {
                const other = layerOf(type.id);
                return (
                  <li key={type.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={typeIds.has(type.id)}
                        onChange={(event) =>
                          toggle(type.id, event.currentTarget.checked)
                        }
                      />
                      <i
                        className="metamodel-type-color"
                        style={{ background: type.color }}
                        aria-hidden="true"
                      />
                      <span>{type.name}</span>
                      {other && other.id !== layer?.id && (
                        <small className="muted">{other.label}</small>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">{t("inventory.metamodel.noTypesYet")}</p>
          )}
        </fieldset>
      </Form>
    </DetailPanel>
  );
}

/**
 * The requests that save a layer, in order: its name (which creates a new layer at the
 * end), its position, then the types that join or leave it. Each one is sent with the
 * version the previous one returned.
 */
export function layerRequests(
  layers: InventoryLayers,
  definitions: readonly Pick<InventoryDefinition, "id">[],
  draft: {
    id: string;
    label: string;
    position: number;
    typeIds: ReadonlySet<string>;
  },
): { path: string; body: object }[] {
  const requests: { path: string; body: object }[] = [];
  const existing = layers.layers.find((l) => l.id === draft.id);
  if (draft.label !== existing?.label)
    requests.push({
      path: `/api/v1/inventory/layers/${draft.id}`,
      body: { label: draft.label },
    });
  const order = layers.layers.map((l) => l.id);
  if (!existing) order.push(draft.id);
  const ids = order.filter((id) => id !== draft.id);
  ids.splice(draft.position, 0, draft.id);
  if (ids.join() !== order.join())
    requests.push({ path: "/api/v1/inventory/layers", body: { ids } });
  const before = new Set(existing?.typeIds ?? []);
  for (const type of definitions) {
    const wanted = draft.typeIds.has(type.id);
    if (wanted !== before.has(type.id))
      requests.push({
        path: `/api/v1/inventories/${type.id}/layer`,
        body: { layerId: wanted ? draft.id : null },
      });
  }
  return requests;
}
