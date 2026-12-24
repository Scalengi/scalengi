import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Map,
  List,
  Layers,
  Spline,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
} from "lucide-react";
import {
  inventoriesSchema,
  inventoryLayerLimit,
  inventoryLayersSchema,
  inventoryRelationsSchema,
  metamodelPresetSchema,
  okSchema,
} from "@scalengi/contracts";
import type { InventoryRelationInput } from "@scalengi/contracts";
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
import { MetamodelView } from "./MetamodelView.js";
import { createRelation, incomplete, relationsOf } from "./model/relations.js";
import { LayerPanel } from "./LayerPanel.js";
import { RelationPanel } from "./RelationPanel.js";
import { TypePanel } from "./TypePanel.js";
import { useI18n } from "../../shared/i18n/public.js";
import { confirmLeave } from "../../shared/unsaved-changes.js";
/**
 * Settings › Metamodel: the map as an overview, then the types,
 * the relations and the layers as lists. Whatever the view, an element opens in the panel on the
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
      const [current, preset, layers, relations] = await Promise.all([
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
        api.request("/api/v1/inventory/relations", inventoryRelationsSchema, {
          signal,
        }),
      ]);
      return { current, preset, layers, relations };
    },
    [api],
  );
  const { state, reload } = useResource(load, true, sameResource);
  const [view, setView] = useState<"map" | "types" | "relations" | "layers">(
    "map",
  );
  const { t } = useI18n();
  const [proposed, setProposed] = useState(false);
  const selected = initialType;
  // `#settings/metamodel?new` opens the type form directly (Inventories empty state).
  const [edit, setEdit] = useState<"new" | "existing" | null>(() =>
    new URLSearchParams(location.hash.split("?")[1]).has("new") ? "new" : null,
  );
  // Layer in the panel of the layers view: its id, or "new".
  const [layerId, setLayerId] = useState<string | null>(null);
  // Relation in the panel, over the type it was opened from: its id, or a new one.
  const [relationId, setRelationId] = useState<string | null>(null);
  const [newRelation, setNewRelation] = useState<InventoryRelationInput | null>(
    null,
  );
  const openRelation = (id: string | null) => {
    setNewRelation(null);
    setRelationId(id);
  };
  // Only the relations whose opposite text is still to write.
  const [toComplete, setToComplete] = useState(false);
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
  const relationColumns = useMemo<ColumnDef<RelationRow>[]>(
    () => [
      {
        id: "source",
        header: t("inventory.relations.source"),
        accessorFn: (row) => row.source,
        meta: { filter: "select" },
      },
      {
        id: "forward",
        header: t("inventory.relations.reads"),
        accessorFn: (row) => row.forward,
        cell: ({ row: { original } }) => <strong>{original.forward}</strong>,
      },
      {
        id: "target",
        header: t("inventory.relations.target"),
        accessorFn: (row) => row.target,
        meta: { filter: "select" },
      },
      {
        id: "reverse",
        header: t("inventory.relations.otherDirection"),
        accessorFn: (row) => row.reverse ?? "",
        cell: ({ row: { original } }) =>
          original.reverse ?? (
            <span className="badge">{t("inventory.relations.toComplete")}</span>
          ),
      },
      {
        id: "allowed",
        header: t("inventory.relations.allowed"),
        accessorFn: (row) =>
          t(`inventory.relations.cardinality.${row.allowed}`),
        meta: { filter: "select" },
      },
      {
        id: "links",
        header: t("inventory.relations.inUse"),
        accessorFn: (row) => row.links ?? 0,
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
  const stored = state.data.relations;
  const preview = proposed || current.inventories.length === 0;
  const definitions = preview ? preset.definitions : current.inventories;
  // The proposed model shows its own layers; the organization's otherwise.
  const groups = preview ? preset.groups : layers.layers;
  const type = definitions.find((d) => d.id === selected);
  const editable = current.inventories.find((d) => d.id === selected);
  const relations: readonly InventoryRelationInput[] = preview
    ? preset.relations
    : stored.relations;
  const storedRelation = preview
    ? undefined
    : stored.relations.find((r) => r.id === relationId);
  const relation =
    newRelation ?? relations.find((r) => r.id === relationId) ?? null;
  const layer = layers.layers.find((l) => l.id === layerId) ?? null;
  const choose = (id: string | null) => {
    setDeleting(false);
    openRelation(null);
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
    relations: relationsOf(d.id, relations).length,
  }));
  const nameOf = (id: string) =>
    definitions.find((d) => d.id === id)?.name ??
    t("inventory.metamodel.typeUnavailable");
  const missing = relations.filter(incomplete).length;
  const relationRows: RelationRow[] = relations
    .filter((r) => !toComplete || !missing || incomplete(r))
    .map((r): RelationRow => ({
      id: r.id,
      source: nameOf(r.sourceTypeId),
      forward: r.forwardLabel,
      target: nameOf(r.targetTypeId),
      reverse: r.symmetric ? r.forwardLabel : r.reverseLabel,
      allowed: `${r.sourcesPerTarget}_${r.targetsPerSource}`,
      links: stored.relations.find((s) => s.id === r.id)?.links ?? null,
    }))
    .sort(
      (a, b) =>
        a.source.localeCompare(b.source) || a.target.localeCompare(b.target),
    );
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
  // The types of a relation are inventories that exist, never proposed ones.
  const canRelate = stored.canEdit && !preview;
  const createRelationFrom = (sourceTypeId?: string) =>
    guarded(() => {
      setRelationId(null);
      setNewRelation(createRelation(current.inventories, sourceTypeId));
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
      : view === "relations"
        ? canRelate && (
            <Button className="primary" onClick={() => createRelationFrom()}>
              <Plus size={15} /> {t("inventory.relations.create")}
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
          relationKeys={stored.relations
            .filter((r) => r.sourceTypeId === editable?.id)
            .map((r) => r.key)}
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
        relations={relations}
        groups={groups}
        onOpenRelation={(id) => guarded(() => openRelation(id))}
        onAddRelation={
          canRelate && editable
            ? () => createRelationFrom(editable.id)
            : undefined
        }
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
  const relationDetail = relation ? (
    <RelationPanel
      key={`${relation.id}:${storedRelation?.version ?? 0}`}
      api={api}
      relation={relation}
      version={storedRelation?.version ?? null}
      links={storedRelation?.links ?? null}
      types={definitions}
      canEdit={canRelate}
      onSaved={(id) => {
        openRelation(id);
        reload();
      }}
      onDeleted={() => {
        openRelation(null);
        reload();
      }}
      onClose={() => openRelation(null)}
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
              relations: relations.length,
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
            aria-pressed={view === "relations"}
            onClick={() => guarded(() => setView("relations"))}
          >
            <Spline size={14} /> {t("inventory.metamodel.relations")}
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
        {view === "relations" && missing > 0 && (
          <Button
            aria-pressed={toComplete}
            title={t("inventory.relations.toCompleteHint")}
            onClick={() => setToComplete(!toComplete)}
          >
            {t("inventory.relations.toCompleteCount", { count: missing })}
          </Button>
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
                openRelation(null);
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
      <ListWithDetail
        detail={
          view === "layers"
            ? layerDetail
            : view === "relations"
              ? relationDetail
              : (relationDetail ?? typeDetail)
        }
      >
        {view === "map" && definitions.length > 0 && (
          <MetamodelView
            definitions={definitions}
            relations={relations}
            groups={groups}
            selectedId={selected}
            selectedRelationId={relation?.id}
            onOpen={(id) => guarded(() => choose(id))}
            onOpenRelation={(id) => guarded(() => openRelation(id))}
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
        {view === "relations" && (
          <DataTable
            caption={t("inventory.relations.caption")}
            data={relationRows}
            columns={relationColumns}
            getRowId={(row) => row.id}
            activeId={relation?.id}
            onOpen={(row) => guarded(() => openRelation(row.id))}
            hasMore={false}
            loading={false}
            onLoadMore={() => undefined}
            density="compact"
            empty={
              <Empty title={t("inventory.relations.none")}>
                {canRelate && (
                  <Button
                    className="primary"
                    onClick={() => createRelationFrom()}
                  >
                    <Plus size={15} /> {t("inventory.relations.create")}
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
type RelationRow = {
  id: string;
  source: string;
  forward: string;
  target: string;
  reverse: string | null;
  /** Sources per target, then targets per source. */
  allowed: `${"single" | "multiple"}_${"single" | "multiple"}`;
  links: number | null;
};
