import type { DiagramDocument, ShapeRegistry } from "@scalengi/modeling/core";
import {
  activeCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../../shared/i18n/catalog.js";

/** Texts follow the language of the closest i18n provider (ADR 0033). */
const say = (key: MessageKey, params?: MessageParams) =>
  translate(activeCatalog(), key, params);
/** Stable native order provides a bounded fallback when no connector defines a next step. */
export function presentationSteps(
  document: DiagramDocument,
  registry: ShapeRegistry,
) {
  const nodes = document.nodes.filter(
    (n) => !registry.get(n.shapeId)?.container,
  );
  const ids = new Set(nodes.map((n) => n.id));
  const next = new Map<string, Set<string>>(),
    previous = new Map<string, Set<string>>();
  for (const edge of document.edges) {
    if (!ids.has(edge.sourceNodeId) || !ids.has(edge.targetNodeId)) continue;
    const forward = next.get(edge.sourceNodeId) ?? new Set<string>();
    forward.add(edge.targetNodeId);
    next.set(edge.sourceNodeId, forward);
    const back = previous.get(edge.targetNodeId) ?? new Set<string>();
    back.add(edge.sourceNodeId);
    previous.set(edge.targetNodeId, back);
  }
  return nodes.map((node, index) => ({
    id: node.id,
    label:
      node.label ||
      registry.get(node.shapeId)?.title ||
      say("modeling.raci.element"),
    next: [...(next.get(node.id) ?? [])].slice(0, 32),
    previous: [...(previous.get(node.id) ?? [])].slice(0, 32),
    fallbackNext: nodes[index + 1]?.id ?? null,
    fallbackPrevious: nodes[index - 1]?.id ?? null,
  }));
}
