import type { DiagramDocument, ShapeRegistry } from "@scalengi/modeling/core";
import type { CanvasProjection } from "@scalengi/contracts";

export type ProjectedLink = CanvasProjection["links"][number];
export type InheritedProjectedLink = { link: ProjectedLink; from: string };

/**
 * Links an element inherits from its containers, like the RACI held by a
 * lane: the nearest container wins for a given target, and a target the element
 * already links to itself is not repeated. The projection is already filtered by
 * the reader's rights, so nothing hidden is revealed.
 */
export function inheritedLinks(
  document: DiagramDocument,
  registry: ShapeRegistry,
  projection: CanvasProjection | null,
  elementId: string,
): InheritedProjectedLink[] {
  if (!projection?.links.length) return [];
  const nodes = new Map(document.nodes.map((node) => [node.id, node]));
  const seen = new Set(
    projection.links
      .filter((link) => link.elementId === elementId)
      .map((link) => `${link.targetType}:${link.targetId}`),
  );
  const result: InheritedProjectedLink[] = [];
  const visited = new Set<string>([elementId]);
  let parent = nodes.get(elementId)?.parentId;
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    const container = nodes.get(parent);
    if (!container) break;
    const from =
      container.label || registry.get(container.shapeId)?.title || "";
    for (const link of projection.links) {
      if (link.elementId !== container.id) continue;
      const key = `${link.targetType}:${link.targetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ link, from });
    }
    parent = container.parentId;
  }
  return result;
}
