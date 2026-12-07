// Rows of a catalog page and diagram levels, computed from the catalog detail.
// Explicit sibling order and hierarchy numbers in the APQC way (1.0, 1.1, 1.1.1).
// Pure functions: no React, no request. The server keeps a child in its parent's
// category, at most five levels deep, and only returns diagrams the person may read.
import { maxDiagramDepth, type CatalogDetail } from "@scalengi/contracts";
import type { MessageKey } from "./i18n/public.js";

export type Diagram = CatalogDetail["processes"][number];
export type Category = CatalogDetail["categories"][number];
export type Row = {
  /** null for diagrams without a category, always last. */
  category: Category | null;
  /** Diagrams without a readable parent, in their explicit order. */
  roots: Diagram[];
  /** Every diagram of the row, children included. */
  total: number;
};
export type Tree = {
  rows: Row[];
  childrenOf: (id: string) => Diagram[];
  depthOf: (id: string) => number;
  /** Hierarchy number: "2.0" for the second top diagram, "2.1.3" below it. */
  numberOf: (id: string) => string;
  /** Readable ancestors, from the top diagram down to the parent. */
  ancestorsOf: (id: string) => Diagram[];
  byId: Map<string, Diagram>;
};

export function buildTree(
  detail: Pick<CatalogDetail, "categories" | "processes"> & {
    /** Numbers of the whole hierarchy, from the server. */
    numbers?: Record<string, string>;
  },
): Tree {
  const byId = new Map(detail.processes.map((p) => [p.id, p]));
  const children = new Map<string, Diagram[]>();
  const roots: Diagram[] = [];
  for (const p of detail.processes) {
    // A parent the person cannot read is absent: the child then shows at the top.
    if (p.parentId && byId.has(p.parentId) && p.parentId !== p.id) {
      const list = children.get(p.parentId) ?? [];
      list.push(p);
      children.set(p.parentId, list);
    } else roots.push(p);
  }
  const byName = (a: Diagram, b: Diagram) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  // Siblings follow their explicit order; equal positions fall back to the name.
  const byOrder = (a: Diagram, b: Diagram) =>
    a.position - b.position || byName(a, b) || a.id.localeCompare(b.id);
  for (const list of children.values()) list.sort(byOrder);
  const depths = new Map<string, number>();
  const depthOf = (id: string): number => {
    const known = depths.get(id);
    if (known) return known;
    let depth = 1;
    let current = byId.get(id);
    const seen = new Set<string>();
    while (
      current?.parentId &&
      byId.has(current.parentId) &&
      !seen.has(current.id)
    ) {
      seen.add(current.id);
      depth += 1;
      current = byId.get(current.parentId);
    }
    depths.set(id, depth);
    return depth;
  };
  const known = new Set(detail.categories.map((c) => c.id));
  const rowOf = (p: Diagram) =>
    p.categoryId && known.has(p.categoryId) ? p.categoryId : null;
  const totals = new Map<string | null, number>();
  for (const p of detail.processes) {
    // A branch sits in the row of its top diagram.
    let top = p;
    const seen = new Set<string>();
    while (top.parentId && byId.has(top.parentId) && !seen.has(top.id)) {
      seen.add(top.id);
      top = byId.get(top.parentId)!;
    }
    const key = rowOf(top);
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const rows: Row[] = [...detail.categories, null].map((category) => ({
    category,
    // Explicit order; on equal positions, diagrams with sub-diagrams open the row.
    roots: roots
      .filter((p) => rowOf(p) === (category?.id ?? null))
      .sort(
        (a, b) =>
          a.position - b.position ||
          Number(children.has(b.id)) - Number(children.has(a.id)) ||
          byOrder(a, b),
      ),
    total: totals.get(category?.id ?? null) ?? 0,
  }));
  // Top diagrams are numbered across the rows, in the order of the rows.
  const numbers = new Map<string, string>();
  const number = (p: Diagram, path: readonly number[], seen: Set<string>) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    numbers.set(p.id, hierarchyNumber(path));
    (children.get(p.id) ?? []).forEach((child, i) =>
      number(child, [...path, i + 1], seen),
    );
  };
  const seen = new Set<string>();
  rows.flatMap((row) => row.roots).forEach((p, i) => number(p, [i + 1], seen));
  return {
    rows: rows.filter((row) => row.category || row.roots.length),
    childrenOf: (id) => children.get(id) ?? [],
    depthOf,
    numberOf: (id) => detail.numbers?.[id] ?? numbers.get(id) ?? "",
    ancestorsOf: (id) => {
      const out: Diagram[] = [];
      let current = byId.get(id);
      while (
        current?.parentId &&
        byId.has(current.parentId) &&
        out.length < maxDiagramDepth
      ) {
        current = byId.get(current.parentId)!;
        out.unshift(current);
      }
      return out;
    },
    byId,
  };
}

/** APQC hierarchy identifier: [2] → "2.0", [2, 1, 3] → "2.1.3". */
export function hierarchyNumber(path: readonly number[]): string {
  return path.length === 1 ? `${path[0]}.0` : path.join(".");
}

/** Name of a level: the catalog's own, otherwise null so the caller shows "Niveau n". */
export function levelLabel(
  labels: readonly string[],
  depth: number,
): string | null {
  return labels[depth - 1]?.trim() || null;
}

/**
 * Title of an unfolded band of sub-diagrams: the parent's own title first, then the
 * catalog's template where {parent} is the parent's name; null means the default text.
 */
export function bandTitle(
  parent: Pick<Diagram, "name" | "childrenTitle">,
  catalogTemplate: string | null | undefined,
): string | null {
  if (parent.childrenTitle?.trim()) return parent.childrenTitle.trim();
  if (catalogTemplate?.trim())
    return catalogTemplate.trim().replaceAll("{parent}", parent.name);
  return null;
}

/** Diagrams that may become the parent of `id`: same catalog, not itself nor below it, room left. */
export function parentCandidates(
  tree: Tree,
  id: string,
  maxDepth = maxDiagramDepth,
): Diagram[] {
  const below = new Set<string>([id]);
  const stack = [id];
  let height = 1;
  const heights = new Map<string, number>([[id, 1]]);
  while (stack.length) {
    const current = stack.pop()!;
    for (const child of tree.childrenOf(current)) {
      below.add(child.id);
      const h = heights.get(current)! + 1;
      heights.set(child.id, h);
      height = Math.max(height, h);
      stack.push(child.id);
    }
  }
  return [...tree.byId.values()]
    .filter((p) => !below.has(p.id) && tree.depthOf(p.id) + height <= maxDepth)
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}

/** Whether a sub-diagram may still be created under `id` (five levels at most). */
export function canHaveChildren(tree: Tree, id: string): boolean {
  return tree.depthOf(id) < maxDiagramDepth;
}

/**
 * Level presets of the catalog settings. Names come from the interface catalogs
 * in the person's language; "apqc" follows the five levels of a process classification
 * framework, without any of its content.
 */
export const levelPresets = {
  apqc: [
    "catalog.levels.apqc.category",
    "catalog.levels.apqc.group",
    "catalog.levels.apqc.process",
    "catalog.levels.apqc.activity",
    "catalog.levels.apqc.task",
  ],
  macro: [
    "catalog.levels.macro.macro",
    "catalog.levels.macro.process",
    "catalog.levels.macro.subprocess",
  ],
} as const satisfies Record<string, readonly MessageKey[]>;
export type LevelPreset = keyof typeof levelPresets | "custom";

/** Preset whose names are exactly `labels`, otherwise "custom". */
export function presetOf(
  labels: readonly string[],
  names: (preset: keyof typeof levelPresets) => readonly string[],
): LevelPreset {
  const trimmed = labels.map((l) => l.trim());
  while (trimmed.length && !trimmed[trimmed.length - 1]) trimmed.pop();
  for (const preset of Object.keys(
    levelPresets,
  ) as (keyof typeof levelPresets)[])
    if (
      names(preset).length === trimmed.length &&
      names(preset).every((name, i) => name === trimmed[i])
    )
      return preset;
  return "custom";
}

/** New index of a sibling moved one step up (-1) or down (+1), or null at an end. */
export function stepIndex(
  siblings: readonly Pick<Diagram, "id">[],
  id: string,
  step: -1 | 1,
): number | null {
  const index = siblings.findIndex((p) => p.id === id);
  const next = index + step;
  return index < 0 || next < 0 || next >= siblings.length ? null : next;
}

/**
 * Every diagram of a catalog in its reading order (rows, then each branch
 * depth first, as numbered), optionally kept to one row and one status. A category or
 * status filter inside a catalog lists the map in this order rather than by date.
 */
export function inHierarchyOrder(
  tree: Tree,
  filter: { categoryId?: string | null; status?: string | null } = {},
): Diagram[] {
  const out: Diagram[] = [];
  const seen = new Set<string>();
  // A status belongs to diagrams; an entry without a diagram stays only as
  // the heading of descendants that match.
  const matches = (p: Diagram): boolean =>
    p.hasDiagram
      ? p.status === filter.status
      : tree.childrenOf(p.id).some(function below(child): boolean {
          return (
            (child.hasDiagram && child.status === filter.status) ||
            tree.childrenOf(child.id).some(below)
          );
        });
  const walk = (p: Diagram) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    if (!filter.status || matches(p)) out.push(p);
    for (const child of tree.childrenOf(p.id)) walk(child);
  };
  for (const row of tree.rows)
    if (!filter.categoryId || row.category?.id === filter.categoryId)
      row.roots.forEach(walk);
  return out;
}

/** Deepest level the catalog holds (1 when it has no sub-diagram). */
export function deepestLevel(tree: Tree): number {
  let deepest = 0;
  for (const id of tree.byId.keys())
    deepest = Math.max(deepest, tree.depthOf(id));
  return Math.max(deepest, 1);
}
/**
 * Diagrams to keep folded so that levels 1 to `level` show and nothing
 * deeper: every diagram at `level` or below that has children. `Infinity` unfolds all.
 */
export function foldedFrom(tree: Tree, level: number): Set<string> {
  const folded = new Set<string>();
  for (const id of tree.byId.keys())
    if (tree.depthOf(id) >= level && tree.childrenOf(id).length) folded.add(id);
  return folded;
}
