import type { DiagramDocument } from "@scalengi/modeling/core";
import type { CanvasProjection } from "@scalengi/contracts";
import { raciCells, raciIndex, raciTypes } from "./raci.js";
import {
  activeCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../../shared/i18n/catalog.js";

/** Texts follow the language of the closest i18n provider (ADR 0033). */
const say = (key: MessageKey, params?: MessageParams) =>
  translate(activeCatalog(), key, params);
export type CanvasBadge = {
  id: string;
  placement: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  label: string;
  type:
    | "executor"
    | "supervisor"
    | "improver"
    | "viewer"
    | "process"
    | "inventory"
    | "external";
  count: number;
  targetId?: string;
  /** Inventory badges: the inventory of the single linked object. */
  inventoryId?: string;
  /** Diagram badges: the element the single linked diagram opens on. */
  targetElementId?: string;
};
/** Presentation-only projection; no native fields or permissions are modified. */
export function canvasBadges(
  document: DiagramDocument,
  projection: CanvasProjection,
) {
  const result = new Map<string, CanvasBadge[]>();
  const index = raciIndex(document, projection.assignments);
  const linked = new Map<string, CanvasProjection["links"]>();
  for (const link of projection.links) {
    const group = linked.get(link.elementId) ?? [];
    group.push(link);
    linked.set(link.elementId, group);
  }
  for (const node of document.nodes) {
    const badges: CanvasBadge[] = [];
    const { cells, truncated } = raciCells(node, index);
    for (const type of raciTypes) {
      const items = cells[type];
      if (!items.length) continue;
      const details = items
        .slice(0, 6)
        .map((item) =>
          item.inheritedFrom
            ? say("modeling.badges.inherited", { name: item.label })
            : item.label,
        )
        .join(", ");
      badges.push({
        id: `responsibility:${type}`,
        placement: "top-left",
        type,
        count: items.length,
        label: say("modeling.badges.list", {
          kind: say(`modeling.badges.${type}`),
          items: `${details}${items.length > 6 || truncated ? ", …" : ""}`,
        }),
      });
    }
    for (const type of ["process", "inventory", "external"] as const) {
      const links = (linked.get(node.id) ?? []).filter(
        (link) => link.targetType === type,
      );
      if (!links.length) continue;
      badges.push({
        id: `links:${type}`,
        placement: "bottom-left",
        type,
        count: links.length,
        label: say("modeling.badges.list", {
          kind: say(`modeling.badges.${type}`),
          items: `${links
            .slice(0, 6)
            .map((link) => link.label)
            .join(", ")}${links.length > 6 ? ", …" : ""}`,
        }),
        // An external badge always shows the list: leaving Scalengi is a click on a link.
        ...(links.length === 1 && type !== "external"
          ? { targetId: links[0]!.targetId }
          : {}),
        ...(links.length === 1 && links[0]!.inventoryId
          ? { inventoryId: links[0]!.inventoryId }
          : {}),
        ...(links.length === 1 &&
        links[0]!.targetElementId &&
        !links[0]!.targetElementMissing
          ? { targetElementId: links[0]!.targetElementId }
          : {}),
      });
    }
    if (badges.length) result.set(node.id, badges);
  }
  return result;
}
