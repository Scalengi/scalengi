import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  Map,
  List,
  Layers,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
} from "lucide-react";
import {
  inventoriesSchema,
  inventoryLayerLimit,
  inventoryLayersSchema,
  metamodelPresetSchema,
  okSchema,
} from "@scalengi/contracts";
import type { InventoryDefinition } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import {
  Button,
  Empty,
  ErrorNotice,
  InlineConfirm,
  Loading,
} from "../../shared/ui.js";
import {
  DetailPanel,
  ListWithDetail,
} from "../../shared/detail-panel/DetailPanel.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import {
  useResource,
  useMutation,
  sameResource,
} from "../../shared/use-resource.js";
import { DefinitionForm as InventoryDefinitionForm } from "./DefinitionForm.js";
import { RepositoryTransfer } from "./RepositoryTransfer.js";
import { InventoryAccess } from "./InventoryAccess.js";
import { InventorySource } from "./InventorySource.js";
import { MetamodelView } from "./MetamodelView.js";
import { groupAttributes } from "./model/public.js";
import { LayerPanel } from "./LayerPanel.js";
import type { MetamodelLayer } from "./metamodel-projection.js";
import { useI18n } from "../../shared/i18n/public.js";
import { confirmLeave } from "../../shared/unsaved-changes.js";
/**
 * Settings › Metamodel: the map as an overview, then the types
 * and the layers as lists. Whatever the view, an element opens in the panel on the
 * right, where it is edited, saved or deleted, like every administration page.
 */
export function MetamodelSettings({
  api,
  initialType,
}: {
  api: ApiClient;
  initialType: string | null;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [current, preset, layers] = await Promise.all([
        api.request("/api/v1/inventories", inventoriesSchema, { signal }),
        api.request(
          "/api/v1/inventory/metamodel/default",
          metamodelPresetSchema,
          { signal },
        ),
        // The organization's own layers.
        api.request("/api/v1/inventory/layers", inventoryLayersSchema, {
          signal,
        }),
      ]);
      return { current, preset, layers };
    },
    [api],
  );
  const { state, reload } = useResource(load, true, sameResource);
  const [view, setView] = useState<"map" | "types" | "layers">("map");
  const { t } = useI18n();
  const [proposed, setProposed] = useState(false);
  const selected = initialType;
  // `#settings/metamodel?new` opens the type form directly (Inventories empty state).
  const [edit, setEdit] = useState<"new" | "existing" | null>(() =>
    new URLSearchParams(location.hash.split("?")[1]).has("new") ? "new" : null,
  );
  // Layer in the panel of the layers view: its id, or "new".
  const [layerId, setLayerId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 30000);
    return () => clearInterval(timer);
  }, [reload]);
  const install = useMutation(() => {
    setProposed(false);
    reload();
  });
  const removal = useMutation(() => {
    setDeleting(false);
    location.hash = "#settings/metamodel";
    reload();
  });
  const typeColumns = useMemo<ColumnDef<TypeRow>[]>(
    () => [
      {
        id: "name",
        header: t("inventory.metamodel.type"),
        accessorFn: (row) => row.name,
        cell: ({ row: { original } }) => (
          <span className="metamodel-type-link">
            <i
              className="metamodel-type-color"
              style={{ background: original.color }}
              aria-hidden="true"
            />
            {original.name}
          </span>
        ),
      },
      {
        id: "layer",
        header: t("inventory.metamodel.layer"),
        accessorFn: (row) => row.layer,
        meta: { filter: "select" },
      },
      {
        id: "attributes",
        header: t("inventory.definition.attributes"),
        accessorFn: (row) => row.attributes,
        meta: { filter: "number" },
        size: 120,
      },
      {
        id: "relations",
        header: t("inventory.metamodel.relations"),
        accessorFn: (row) => row.relations,
        meta: { filter: "number" },
        size: 120,
      },
    ],
    [t],
  );
  const layerColumns = useMemo<ColumnDef<LayerRow>[]>(
    () => [
      {
        id: "position",
        header: t("inventory.metamodel.position"),
        accessorFn: (row) => row.position,
        meta: { filter: "number" },
        size: 110,
      },
      {
        id: "label",
        header: t("inventory.metamodel.layer"),
        accessorFn: (row) => row.label,
        cell: ({ row: { original } }) => (
          <span className="metamodel-type-link">
            <Layers size={14} aria-hidden="true" />
            {original.label}
          </span>
        ),
      },
      {
        id: "types",
        header: t("inventory.metamodel.typesHeader"),
        accessorFn: (row) => row.types,
        cell: ({ row: { original } }) =>
          original.types || <span className="cell-empty">—</span>,
      },
    ],
    [t],
  );
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const { current, preset, layers } = state.data;
  const preview = proposed || current.inventories.length === 0;
  const definitions = preview ? preset.definitions : current.inventories;
  // The proposed model shows its own layers; the organization's otherwise.
  const groups = preview ? preset.groups : layers.layers;
  const type = definitions.find((d) => d.id === selected);
  const editable = current.inventories.find((d) => d.id === selected);
  const relations = definitions.flatMap((d) =>
    d.attributes.filter((a) => a.type === "relation"),
  ).length;
  const layer = layers.layers.find((l) => l.id === layerId) ?? null;
  const choose = (id: string | null) => {
    setDeleting(false);
    location.hash = id
      ? `#settings/metamodel?typeId=${id}`
      : "#settings/metamodel";
  };
  const typeRows: TypeRow[] = definitions.map((d) => ({
    id: d.id,
    name: d.name,
    color: d.color,
    layer:
      groups.find((g) => g.typeIds.includes(d.id))?.label ??
      t("inventory.metamodel.otherTypes"),
    attributes: d.attributes.filter((a) => a.type !== "relation").length,
    relations: d.attributes.filter((a) => a.type === "relation").length,
  }));
  const layerRows: LayerRow[] = layers.layers.map((l, index) => ({
    id: l.id,
    position: index + 1,
    label: l.label,
    types: current.inventories
      .filter((d) => l.typeIds.includes(d.id))
      .map((d) => d.name)
      .join(", "),
  }));
  const layerLimit = layers.layers.length >= inventoryLayerLimit;
  // What replaces the open panel asks first when its form changed.
  const guarded = (act: () => void) => {
    void confirmLeave().then((leave) => {
      if (leave) act();
    });
  };
  const createType = () =>
    guarded(() => {
      setProposed(false);
      setEdit("new");
    });
  const createLayer = () => guarded(() => setLayerId("new"));
  const createAction =
    view === "layers"
      ? layers.canEdit && (
          <Button
            className="primary"
            disabled={layerLimit}
            title={layerLimit ? t("inventory.metamodel.layerLimit") : undefined}
            onClick={createLayer}
          >
            <Plus size={15} /> {t("inventory.metamodel.createLayer")}
          </Button>
        )
      : current.canEdit && (
          <Button className="primary" onClick={createType}>
            <Plus size={15} /> {t("inventory.metamodel.createType")}
          </Button>
        );
  const typeDetail =
    edit && current.canEdit ? (
      <DetailPanel
        // A fresh panel per form: it opens at its top, never at the previous scroll.
        key={edit + selected}
        title={
          edit === "existing"
            ? t("inventory.definition.editType")
            : t("inventory.definition.newType")
        }
        heading={
          edit === "existing" && editable ? (
            <>
              <i
                className="metamodel-type-color"
                style={{ background: editable.color }}
                aria-hidden="true"
              />
              {t("inventory.definition.editType")}
              <small className="metamodel-panel-subtitle">
                {editable.name}
              </small>
            </>
          ) : undefined
        }
        onClose={() => setEdit(null)}
        className="metamodel-panel metamodel-form-panel"
      >
        <InventoryDefinitionForm
          api={api}
          metamodel
          definition={edit === "existing" ? editable : undefined}
          definitions={current.inventories}
          layers={layers}
          onCancel={() => setEdit(null)}
          onSaved={(id) => {
            setEdit(null);
            choose(id);
            reload();
          }}
        />
      </DetailPanel>
    ) : type ? (
      <TypePanel
        key={type.id}
        api={api}
        inventoryId={editable ? type.id : null}
        onAccessChanged={reload}
        type={type}
        definitions={definitions}
        groups={groups}
        onOpen={choose}
        onClose={() => choose(null)}
        notice={
          deleting &&
          editable && (
            <InlineConfirm
              title={t("inventory.metamodel.delete")}
              description={t("inventory.metamodel.deleteDescription")}
              busy={removal.busy}
              error={removal.error}
              onCancel={() => setDeleting(false)}
              onConfirm={() =>
                void removal.run(() =>
                  api.request(`/api/v1/inventories/${editable.id}`, okSchema, {
                    method: "DELETE",
                    body: { expectedVersion: editable.version },
                  }),
                )
              }
            />
          )
        }
        actions={
          editable && !preview && current.canEdit ? (
            <>
              <Button onClick={() => setEdit("existing")}>
                <Pencil size={14} /> {t("inventory.definition.editType")}
              </Button>
              <Button
                className="ghost icon-button"
                aria-label={t("inventory.metamodel.deleteThis")}
                title={t("inventory.metamodel.delete")}
                disabled={deleting}
                onClick={() => setDeleting(true)}
              >
                <Trash2 size={14} />
              </Button>
            </>
          ) : undefined
        }
      />
    ) : undefined;
  const layerDetail =
    layerId && (layerId === "new" || layer) ? (
      <LayerPanel
        key={layerId}
        api={api}
        layers={layers}
        layer={layer}
        definitions={current.inventories}
        onSaved={(id) => {
          setLayerId(id);
          reload();
        }}
        onDeleted={() => {
          setLayerId(null);
          reload();
        }}
        onClose={() => setLayerId(null)}
      />
    ) : undefined;
  return (
    <section
      className="admin-page metamodel-settings"
      aria-label={t("inventory.metamodel.title")}
    >
      {/* One bar, like the other administration pages: title and count, views, tools. */}
      <header className="admin-bar">
        <div className="admin-bar-title">
          <h1>{t("inventory.metamodel.title")}</h1>
          <span className="muted" role="status">
            {preview ? `${t("inventory.metamodel.proposed")} · ` : ""}
            {t("inventory.metamodel.counts", {
              types: definitions.length,
              relations,
            })}
          </span>
        </div>
        <div className="tabs" aria-label={t("inventory.metamodel.views")}>
          <Button
            aria-pressed={view === "map"}
            onClick={() => guarded(() => setView("map"))}
          >
            <Map size={14} /> {t("shell.overview")}
          </Button>
          <Button
            aria-pressed={view === "types"}
            onClick={() => guarded(() => setView("types"))}
          >
            <List size={14} /> {t("inventory.metamodel.types")}
          </Button>
          <Button
            aria-pressed={view === "layers"}
            onClick={() =>
              guarded(() => {
                setProposed(false);
                setView("layers");
              })
            }
          >
            <Layers size={14} /> {t("inventory.metamodel.layersTab")}
          </Button>
        </div>
        {view === "types" && (
          <RepositoryTransfer
            api={api}
            canEdit={current.canEdit}
            onChanged={reload}
          />
        )}
        <Button
          className="icon-button"
          aria-label={t("inventory.metamodel.refresh")}
          title={t("inventory.refresh")}
          onClick={reload}
        >
          <RefreshCw size={15} />
        </Button>
        {createAction}
      </header>
      {preset.availability !== "installed" && view !== "layers" && (
        <div className="metamodel-proposal">
          <span>
            {current.inventories.length
              ? t("inventory.metamodel.available")
              : t("inventory.metamodel.ready")}
          </span>
          {current.inventories.length > 0 && (
            <Button
              aria-pressed={proposed}
              onClick={() => {
                setProposed(!proposed);
                setEdit(null);
              }}
            >
              {proposed
                ? t("inventory.metamodel.seeCurrent")
                : t("inventory.metamodel.seeProposed")}
            </Button>
          )}
          {current.canEdit && preset.availability === "available" && (
            <Button
              className="primary"
              disabled={install.busy}
              onClick={() =>
                void install.run(() =>
                  api.request(
                    "/api/v1/inventory/metamodel/default",
                    inventoriesSchema,
                    { method: "POST", body: {} },
                  ),
                )
              }
            >
              {install.busy
                ? t("inventory.metamodel.adding")
                : t("inventory.metamodel.add")}
            </Button>
          )}
          {(preset.availability === "partial" ||
            preset.availability === "conflict") && (
            <small className="muted">
              {t("inventory.metamodel.customized")}
            </small>
          )}
        </div>
      )}
      {install.error != null && <ErrorNotice error={install.error} />}
      {/* The canvas or the list takes the width; the element opens on the right. */}
      <ListWithDetail detail={view === "layers" ? layerDetail : typeDetail}>
        {view === "map" && definitions.length > 0 && (
          <MetamodelView
            definitions={definitions}
            groups={groups}
            selectedId={selected}
            onOpen={choose}
          />
        )}
        {view === "types" && (
          <DataTable
            caption={t("inventory.metamodel.typesCaption")}
            data={typeRows}
            columns={typeColumns}
            getRowId={(row) => row.id}
            activeId={selected ?? undefined}
            onOpen={(row) => choose(row.id)}
            hasMore={false}
            loading={false}
            onLoadMore={() => undefined}
            density="compact"
            empty={
              <Empty title={t("inventory.metamodel.noTypesYet")}>
                {current.canEdit && (
                  <Button className="primary" onClick={createType}>
                    <Plus size={15} /> {t("inventory.metamodel.createType")}
                  </Button>
                )}
              </Empty>
            }
          />
        )}
        {view === "layers" && (
          <DataTable
            caption={t("inventory.metamodel.layersTitle")}
            data={layerRows}
            columns={layerColumns}
            getRowId={(row) => row.id}
            activeId={layerId ?? undefined}
            onOpen={(row) => guarded(() => setLayerId(row.id))}
            hasMore={false}
            loading={false}
            onLoadMore={() => undefined}
            density="compact"
            empty={
              <Empty title={t("inventory.metamodel.noLayers")}>
                {layers.canEdit && (
                  <Button className="primary" onClick={createLayer}>
                    <Plus size={15} /> {t("inventory.metamodel.createLayer")}
                  </Button>
                )}
              </Empty>
            }
          />
        )}
      </ListWithDetail>
    </section>
  );
}

type TypeRow = {
  id: string;
  name: string;
  color: string;
  layer: string;
  attributes: number;
  relations: number;
};
type LayerRow = { id: string; position: number; label: string; types: string };

type MetamodelType = Pick<
  InventoryDefinition,
  "id" | "name" | "description" | "color" | "attributes" | "attributeGroups"
>;

/** A type of the metamodel in the page's panel: general, attributes, relations. */
function TypePanel({
  api,
  inventoryId,
  onAccessChanged,
  type,
  definitions,
  groups,
  actions,
  notice,
  onOpen,
  onClose,
}: {
  api: ApiClient;
  /** The installed inventory behind the type, whose access can be managed. */
  inventoryId: string | null;
  onAccessChanged: () => void;
  type: MetamodelType;
  definitions: readonly MetamodelType[];
  groups: readonly MetamodelLayer[];
  actions?: ReactNode;
  /** The confirmation of a deletion, at the top of the panel. */
  notice?: ReactNode;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<
    "general" | "attributes" | "relations" | "access" | "odata"
  >("general");
  const fields = type.attributes.filter((a) => a.type !== "relation");
  const outgoing = type.attributes.filter((a) => a.type === "relation");
  const incoming = definitions.flatMap((d) =>
    d.id === type.id
      ? []
      : d.attributes
          .filter(
            (a) => a.type === "relation" && a.relationInventoryId === type.id,
          )
          .map((a) => ({ source: d, attribute: a })),
  );
  const nameOf = (id: string | null | undefined) =>
    definitions.find((d) => d.id === id)?.name ??
    t("inventory.metamodel.typeUnavailable");
  const cardinality = (value: "single" | "multiple" | undefined) =>
    t(
      value === "multiple"
        ? "inventory.definition.multiple"
        : "inventory.definition.single",
    );
  const layer = groups.find((g) => g.typeIds.includes(type.id))?.label;
  const tabs = inventoryId
    ? (["general", "attributes", "relations", "access", "odata"] as const)
    : (["general", "attributes", "relations"] as const);
  return (
    <DetailPanel
      title={t("inventory.metamodel.typeDetail", { name: type.name })}
      heading={
        <>
          <i
            className="metamodel-type-color"
            style={{ background: type.color }}
            aria-hidden="true"
          />
          {type.name}
        </>
      }
      actions={actions}
      onClose={onClose}
      className="metamodel-panel"
    >
      {notice}
      <div className="tabs metamodel-panel-tabs">
        {tabs.map((id) => (
          <Button
            key={id}
            aria-pressed={tab === id}
            onClick={() =>
              void confirmLeave().then((leave) => {
                if (leave) setTab(id);
              })
            }
          >
            {t(`inventory.metamodel.tabs.${id}`)}
            <small>
              {id === "attributes"
                ? fields.length
                : id === "relations"
                  ? outgoing.length + incoming.length
                  : ""}
            </small>
          </Button>
        ))}
      </div>
      {tab === "general" && (
        <dl className="metamodel-facts">
          <dt>{t("catalog.form.descriptionLabel")}</dt>
          <dd>{type.description || t("inventory.metamodel.noDescription")}</dd>
          {layer && (
            <>
              <dt>{t("inventory.metamodel.layer")}</dt>
              <dd>{layer}</dd>
            </>
          )}
          <dt>{t("inventory.definition.attributes")}</dt>
          <dd>{fields.length}</dd>
          <dt>{t("inventory.metamodel.relations")}</dt>
          <dd>{outgoing.length + incoming.length}</dd>
        </dl>
      )}
      {tab === "attributes" &&
        (fields.length ? (
          // One table per attribute group, the default section last.
          groupAttributes(type, fields).map((section, index, all) => (
            <section key={section.id ?? "default"} className="metamodel-group">
              {all.length > 1 || section.id ? (
                <h4>
                  {section.label ?? t("inventory.fields.otherAttributes")}
                </h4>
              ) : null}
              <table className="data-table metamodel-panel-table">
                <thead>
                  <tr>
                    <th>{t("inventory.metamodel.attribute")}</th>
                    <th>{t("inventory.metamodel.fieldType")}</th>
                    <th>{t("inventory.definition.required")}</th>
                  </tr>
                </thead>
                <tbody>
                  {section.attributes.map((a) => (
                    <tr key={a.id}>
                      <td>{a.label}</td>
                      <td>
                        {t(`inventory.definition.types.${a.type}`)}
                        {a.type === "choice" && a.options && (
                          <small className="metamodel-options">
                            {a.options.map((o) => o.label).join(", ")}
                          </small>
                        )}
                      </td>
                      <td>{a.required ? t("inventory.metamodel.yes") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))
        ) : (
          <p className="muted">{t("inventory.metamodel.noAttribute")}</p>
        ))}
      {tab === "access" && inventoryId && (
        <InventoryAccess
          api={api}
          inventoryId={inventoryId}
          name={type.name}
          onChanged={onAccessChanged}
        />
      )}
      {tab === "odata" && inventoryId && (
        <InventorySource
          api={api}
          inventoryId={inventoryId}
          name={type.name}
          attributes={type.attributes}
        />
      )}
      {tab === "relations" && (
        <>
          <h3>{t("inventory.metamodel.outgoing")}</h3>
          {outgoing.length ? (
            <ul className="metamodel-relation-list">
              {outgoing.map((a) => (
                <li key={a.id}>
                  <span>{a.label}</span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      a.relationInventoryId && onOpen(a.relationInventoryId)
                    }
                  >
                    {nameOf(a.relationInventoryId)}
                  </button>
                  <small>{cardinality(a.relationCardinality)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t("inventory.metamodel.noRelation")}</p>
          )}
          <h3>{t("inventory.metamodel.incoming")}</h3>
          {incoming.length ? (
            <ul className="metamodel-relation-list">
              {incoming.map(({ source, attribute }) => (
                <li key={`${source.id}:${attribute.id}`}>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onOpen(source.id)}
                  >
                    {source.name}
                  </button>
                  <span>{attribute.label}</span>
                  <small>{cardinality(attribute.relationCardinality)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t("inventory.metamodel.noRelation")}</p>
          )}
        </>
      )}
    </DetailPanel>
  );
}
