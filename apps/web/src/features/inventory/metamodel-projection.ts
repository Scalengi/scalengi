import type {
  Layer,
  ObjectType,
  RelationType,
} from "./metamodel-map/MetamodelMap.js";
import type {
  InventoryDefinition,
  InventoryRelationInput,
} from "@scalengi/contracts";
import {
  activeCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../../shared/i18n/catalog.js";

/** Texts follow the language of the closest i18n provider (ADR 0033). */
const say = (key: MessageKey, params?: MessageParams) =>
  translate(activeCatalog(), key, params);
export type MetamodelDefinition = Pick<
  InventoryDefinition,
  "id" | "name" | "description" | "color"
>;
/**
 * A layer of the map: the organization's own or one of the proposed model.
 * Types in no layer, or in a layer whose types are all hidden, go to "Other types".
 */
export type MetamodelLayer = {
  readonly id: string;
  readonly label: string;
  readonly typeIds: readonly string[];
};
export function prepareMetamodel(
  definitions: readonly MetamodelDefinition[],
  groups: readonly MetamodelLayer[] = [],
  relations: readonly InventoryRelationInput[] = [],
) {
  const visible = new Set(definitions.map((d) => d.id));
  const layers = groups.filter((g) => g.typeIds.some((id) => visible.has(id)));
  const grouped = new Set(layers.flatMap((g) => g.typeIds));
  const custom = definitions.some((d) => !grouped.has(d.id));
  const layerItems: Layer[] = [
    ...layers.map((g, index) => ({
      id: g.id,
      label: g.label,
      description: "",
      layout: "stacked" as const,
      row: index + 1,
      column: 1,
      side: "right" as const,
      color:
        definitions.find((d) => g.typeIds.includes(d.id))?.color ?? "#64748b",
    })),
    ...(custom
      ? [
          {
            id: "custom",
            label: say("inventory.metamodel.otherTypes"),
            description: "",
            layout: "stacked" as const,
            row: layers.length + 1,
            column: 1,
            side: "right" as const,
            color: "#64748b",
          },
        ]
      : []),
  ];
  const objectTypes: ObjectType[] = definitions.map((d) => ({
    id: d.id,
    label: d.name,
    description: d.description,
    color: d.color,
    layerId: layers.find((g) => g.typeIds.includes(d.id))?.id ?? "custom",
  }));
  const count = (cardinality: "single" | "multiple", required: boolean) =>
    cardinality === "single"
      ? required
        ? "1"
        : "0..1"
      : required
        ? "1..*"
        : "0..*";
  const relationTypes: RelationType[] = relations
    .filter((r) => visible.has(r.sourceTypeId) && visible.has(r.targetTypeId))
    .map((r) => ({
      id: r.id,
      label: r.forwardLabel,
      reverseLabel: r.symmetric ? r.forwardLabel : r.reverseLabel,
      sourceTypeId: r.sourceTypeId,
      targetTypeId: r.targetTypeId,
      sourceCardinality: count(r.sourcesPerTarget, r.sourceRequired),
      targetCardinality: count(r.targetsPerSource, r.targetRequired),
      description: r.description,
    }));
  return {
    title: say("inventory.metamodel.projectionLabel"),
    layers: layerItems,
    objectTypes,
    relationTypes,
  };
}
