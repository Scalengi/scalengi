import type {
  DiagramDocument,
  DiagramNode,
  ShapeRegistry,
} from "@scalengi/modeling/core";
import type {
  ResponsibilityAssignment,
  ResponsibilityItem,
} from "@scalengi/contracts";
import {
  activeCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../../shared/i18n/catalog.js";
import { spreadsheetCell } from "../../shared/csv.js";

/** Texts follow the language of the closest i18n provider (ADR 0033). */
const say = (key: MessageKey, params?: MessageParams) =>
  translate(activeCatalog(), key, params);
export const raciTypes = [
  "executor",
  "supervisor",
  "improver",
  "viewer",
] as const;
export class RaciExportError extends Error {}
type Type = ResponsibilityAssignment["type"];
export type RaciIndex = {
  nodes: Map<string, DiagramNode>;
  assignments: Map<string, ResponsibilityItem[]>;
};
export function raciIndex(
  document: DiagramDocument,
  assignments: readonly ResponsibilityItem[],
): RaciIndex {
  const byElement = new Map<string, ResponsibilityItem[]>();
  for (const item of assignments) {
    const group = byElement.get(item.elementId) ?? [];
    group.push(item);
    byElement.set(item.elementId, group);
  }
  return {
    nodes: new Map(document.nodes.map((node) => [node.id, node])),
    assignments: byElement,
  };
}
export function raciAncestors(node: DiagramNode, index: RaciIndex) {
  const visited = new Set([node.id]),
    parents: DiagramNode[] = [];
  let parentId = node.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = index.nodes.get(parentId);
    if (!parent) break;
    parents.push(parent);
    parentId = parent.parentId;
  }
  return parents;
}
export function raciRows(
  index: RaciIndex,
  registry: ShapeRegistry,
  pool: string | null,
) {
  return [...index.nodes.values()]
    .filter((node) => {
      const shape = registry.get(node.shapeId);
      const relevant =
        /(?:Task|Event|Gateway|SubProcess|Activity)$/.test(
          shape?.semanticType ?? "",
        ) ||
        [
          "core:activity",
          "core:decision",
          "core:event",
          "flowchart:process",
          "flowchart:decision",
          "flowchart:terminal",
        ].includes(node.shapeId) ||
        (!shape?.container && index.assignments.has(node.id));
      return (
        relevant &&
        (!pool ||
          raciAncestors(node, index).some((parent) => parent.id === pool))
      );
    })
    .sort(
      (a, b) =>
        a.position.y - b.position.y ||
        a.position.x - b.position.x ||
        a.id.localeCompare(b.id),
    );
}
export function raciCells(node: DiagramNode, index: RaciIndex) {
  const cells: Record<Type, ResponsibilityItem[]> = {
    executor: [],
    supervisor: [],
    improver: [],
    viewer: [],
  };
  const keys = new Set<string>();
  let inheritedCount = 0;
  for (const source of [node, ...raciAncestors(node, index)]) {
    for (const assignment of index.assignments.get(source.id) ?? []) {
      if (source !== node && ++inheritedCount > 512)
        return { cells, truncated: true };
      const key = `${assignment.type}:${assignment.subjectType}:${assignment.subjectId}`;
      if (keys.has(key)) continue;
      keys.add(key);
      cells[assignment.type].push({
        ...assignment,
        inheritedFrom:
          source === node
            ? null
            : source.label || say("modeling.raci.unnamedContainer"),
      });
    }
  }
  return { cells, truncated: false };
}
export function raciCsv(rows: readonly DiagramNode[], index: RaciIndex) {
  const actors = new Map<string, ResponsibilityItem>();
  const projected = rows.map((node) => ({ node, ...raciCells(node, index) }));
  for (const row of projected)
    for (const type of raciTypes)
      for (const actor of row.cells[type])
        actors.set(`${actor.subjectType}:${actor.subjectId}`, actor);
  const subjects = [...actors.values()].sort(
    (a, b) =>
      a.subjectType.localeCompare(b.subjectType) ||
      a.label.localeCompare(b.label, "fr"),
  );
  if (rows.length * (subjects.length + 1) > 500000)
    throw new RaciExportError(say("modeling.raci.tooLarge"));
  const letters = {
    executor: "R",
    supervisor: "A",
    improver: "C",
    viewer: "I",
  };
  const table = [
    [
      say("modeling.raci.element"),
      ...subjects.map(
        (actor) =>
          `${actor.label} (${say(actor.subjectType === "user" ? "modeling.raci.user" : "modeling.raci.function")})`,
      ),
    ],
    ...projected.map(({ node, cells }) => [
      node.label || say("modeling.unnamedElement"),
      ...subjects.map((actor) =>
        raciTypes
          .filter((type) =>
            cells[type].some(
              (item) =>
                item.subjectId === actor.subjectId &&
                item.subjectType === actor.subjectType,
            ),
          )
          .map((type) => letters[type])
          .join(", "),
      ),
    ]),
  ];
  return (
    "\uFEFF" +
    table.map((row) => row.map(spreadsheetCell).join(";")).join("\r\n")
  );
}
