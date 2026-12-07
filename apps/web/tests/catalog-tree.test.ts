import { expect, it } from "vitest";
import {
  catalogInputSchema,
  processCreationInputSchema,
  processPlacementInputSchema,
  processPositionInputSchema,
} from "@scalengi/contracts";
import {
  bandTitle,
  buildTree,
  canHaveChildren,
  deepestLevel,
  foldedFrom,
  hierarchyNumber,
  inHierarchyOrder,
  levelLabel,
  parentCandidates,
  presetOf,
  stepIndex,
} from "../src/shared/catalog-tree.js";

// Rows of a catalog page and diagram levels. Order and numbers.
const diagram = (
  id: string,
  parentId: string | null,
  categoryId: string | null,
  name = id,
  position = 0,
) => ({
  id,
  name,
  description: "",
  categoryId,
  catalogId: "c",
  ownerId: "o",
  status: "draft" as const,
  version: 1,
  updatedAt: "2026-12-01T00:00:00.000Z",
  favorite: false,
  parentId,
  childrenTitle: null,
  position,
  hasDiagram: true,
});
const category = (id: string, position: number) => ({
  id,
  name: id,
  description: "",
  processCount: 0,
  position,
});
const detail = {
  categories: [category("vendre", 0), category("produire", 1)],
  processes: [
    diagram("macro", null, "vendre"),
    diagram("devis", "macro", "vendre"),
    diagram("credit", "devis", "vendre"),
    diagram("libre", null, null),
    diagram("orphelin", "cache", "produire"),
  ],
};

it("puts top diagrams in their category row and children under their parent", () => {
  const tree = buildTree(detail);
  expect(tree.rows.map((r) => r.category?.id ?? null)).toEqual([
    "vendre",
    "produire",
    null,
  ]);
  expect(tree.rows[0]!.roots.map((p) => p.id)).toEqual(["macro"]);
  expect(tree.rows[0]!.total).toBe(3);
  expect(tree.childrenOf("macro").map((p) => p.id)).toEqual(["devis"]);
  expect(tree.depthOf("credit")).toBe(3);
  // A parent the person cannot read: the child shows at the top of its row.
  expect(tree.rows[1]!.roots.map((p) => p.id)).toEqual(["orphelin"]);
  expect(tree.rows[2]!.roots.map((p) => p.id)).toEqual(["libre"]);
});

it("hides an empty row without category but keeps empty categories", () => {
  const tree = buildTree({
    ...detail,
    processes: [diagram("a", null, "vendre")],
  });
  expect(tree.rows.map((r) => r.category?.id ?? null)).toEqual([
    "vendre",
    "produire",
  ]);
});

it("names levels and band titles, diagram first, then catalog, then default", () => {
  expect(levelLabel(["Macro-processus", "Processus"], 2)).toBe("Processus");
  expect(levelLabel(["Macro-processus", ""], 2)).toBeNull();
  expect(levelLabel([], 1)).toBeNull();
  const parent = { name: "Vendre", childrenTitle: null };
  expect(bandTitle(parent, null)).toBeNull();
  expect(bandTitle(parent, "Étapes de {parent}")).toBe("Étapes de Vendre");
  expect(
    bandTitle({ ...parent, childrenTitle: "Les étapes" }, "Étapes de {parent}"),
  ).toBe("Les étapes");
});

it("offers as parents only diagrams that keep five levels and no cycle", () => {
  const deep = buildTree({
    ...detail,
    processes: [
      ...detail.processes,
      diagram("etape", "credit", "vendre"),
      diagram("tache", "etape", "vendre"),
    ],
  });
  // macro → devis → credit → etape → tache is five levels tall: nothing can take it.
  expect(parentCandidates(deep, "macro").map((p) => p.id)).toEqual([]);
  expect(canHaveChildren(deep, "tache")).toBe(false);
  expect(canHaveChildren(deep, "etape")).toBe(true);
  const tree = buildTree(detail);
  // macro → devis → credit is three levels tall: a top diagram or a level 2 can take it.
  expect(parentCandidates(tree, "macro").map((p) => p.id)).toEqual([
    "libre",
    "orphelin",
  ]);
  // Never itself nor below itself; its current parent stays offered.
  expect(parentCandidates(tree, "devis").map((p) => p.id)).toEqual([
    "libre",
    "macro",
    "orphelin",
  ]);
  expect(parentCandidates(tree, "libre").map((p) => p.id)).toEqual([
    "credit",
    "devis",
    "macro",
    "orphelin",
  ]);
});

it("numbers the hierarchy in the APQC way, following the explicit order", () => {
  expect(hierarchyNumber([2])).toBe("2.0");
  expect(hierarchyNumber([2, 1, 3])).toBe("2.1.3");
  const tree = buildTree({
    categories: [category("piloter", 0), category("realiser", 1)],
    processes: [
      diagram("strategie", null, "piloter"),
      diagram("livrer", null, "realiser", "Livrer", 1),
      diagram("vendre", null, "realiser", "Vendre", 0),
      diagram("devis", "vendre", "realiser", "Zèbre", 0),
      diagram("commande", "vendre", "realiser", "Alpha", 1),
      diagram("credit", "devis", "realiser"),
    ],
  });
  // Top diagrams are numbered across the rows, in the order of the rows.
  expect(tree.numberOf("strategie")).toBe("1.0");
  expect(tree.numberOf("vendre")).toBe("2.0");
  expect(tree.numberOf("livrer")).toBe("3.0");
  // The position wins over the name.
  expect(tree.childrenOf("vendre").map((p) => p.id)).toEqual([
    "devis",
    "commande",
  ]);
  expect(tree.numberOf("commande")).toBe("2.2");
  expect(tree.numberOf("credit")).toBe("2.1.1");
  expect(tree.ancestorsOf("credit").map((p) => p.id)).toEqual([
    "vendre",
    "devis",
  ]);
  expect(tree.ancestorsOf("vendre")).toEqual([]);
});

it("recognizes level presets and steps siblings up or down", () => {
  const names = (preset: "apqc" | "macro") =>
    preset === "apqc"
      ? ["Catégorie", "Groupe de processus", "Processus", "Activité", "Tâche"]
      : ["Macro-processus", "Processus", "Sous-processus"];
  expect(
    presetOf(
      ["Catégorie", "Groupe de processus", "Processus", "Activité", "Tâche"],
      names,
    ),
  ).toBe("apqc");
  expect(
    presetOf(["Macro-processus", "Processus", "Sous-processus", "", ""], names),
  ).toBe("macro");
  expect(presetOf(["Domaine", "Application"], names)).toBe("custom");
  expect(presetOf([], names)).toBe("custom");
  const siblings = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(stepIndex(siblings, "b", -1)).toBe(0);
  expect(stepIndex(siblings, "b", 1)).toBe(2);
  expect(stepIndex(siblings, "a", -1)).toBeNull();
  expect(stepIndex(siblings, "c", 1)).toBeNull();
});

it("validates the new inputs", () => {
  expect(
    processPlacementInputSchema.parse({ parentId: null, childrenTitle: null }),
  ).toEqual({
    parentId: null,
    childrenTitle: null,
  });
  expect(() =>
    processPlacementInputSchema.parse({
      parentId: null,
      childrenTitle: "x".repeat(121),
    }),
  ).toThrow();
  expect(catalogInputSchema.parse({ name: "Qualité" })).toMatchObject({
    levelLabels: [],
    childrenTitle: null,
    showNumbering: false,
  });
  expect(
    catalogInputSchema.parse({
      name: "Q",
      levelLabels: ["1", "2", "3", "4", "5"],
    }).levelLabels,
  ).toHaveLength(5);
  expect(() =>
    catalogInputSchema.parse({
      name: "Q",
      levelLabels: ["1", "2", "3", "4", "5", "6"],
    }),
  ).toThrow();
  expect(processPositionInputSchema.parse({ index: 0 })).toEqual({ index: 0 });
  expect(() => processPositionInputSchema.parse({ index: -1 })).toThrow();
  expect(
    processCreationInputSchema.parse({ name: "Sous-schéma" }).parentId,
  ).toBeNull();
});

it("folds a catalog down to a chosen level", () => {
  const tree = buildTree({
    categories: [],
    processes: [
      diagram("a", null, null),
      diagram("b", "a", null),
      diagram("c", "b", null),
      diagram("d", null, null),
    ],
  });
  expect(deepestLevel(tree)).toBe(3);
  expect([...foldedFrom(tree, 1)].sort()).toEqual(["a", "b"]);
  expect([...foldedFrom(tree, 2)]).toEqual(["b"]);
  expect(foldedFrom(tree, Infinity).size).toBe(0);
  expect(deepestLevel(buildTree({ categories: [], processes: [] }))).toBe(1);
});

// A category or status filter inside a catalog reads in hierarchy order.
it("lists a catalog in its reading order, by row and branch", () => {
  const map = {
    categories: [category("vendre", 0), category("produire", 1)],
    processes: [
      diagram("b", null, "vendre", "B", 1),
      { ...diagram("b1", "b", "vendre", "B1"), status: "active" as const },
      diagram("a", null, "vendre", "A", 0),
      diagram("a2", "a", "vendre", "A2", 1),
      { ...diagram("a1", "a", "vendre", "A1", 0), status: "active" as const },
      diagram("p", null, "produire", "P"),
      diagram("libre", null, null),
    ],
  };
  const tree = buildTree(map);
  const ids = (list: { id: string }[]) => list.map((p) => p.id);
  expect(ids(inHierarchyOrder(tree))).toEqual([
    "a",
    "a1",
    "a2",
    "b",
    "b1",
    "p",
    "libre",
  ]);
  expect(ids(inHierarchyOrder(tree, { categoryId: "vendre" }))).toEqual([
    "a",
    "a1",
    "a2",
    "b",
    "b1",
  ]);
  expect(
    ids(inHierarchyOrder(tree, { categoryId: "vendre", status: "active" })),
  ).toEqual(["a1", "b1"]);
  expect(inHierarchyOrder(tree, { categoryId: "absente" })).toEqual([]);
});

it("an entry without a diagram heads matching descendants only", () => {
  const map = {
    categories: [category("vendre", 0)],
    processes: [
      { ...diagram("macro", null, "vendre", "Macro", 0), hasDiagram: false },
      { ...diagram("proc", "macro", "vendre", "Proc"), hasDiagram: false },
      { ...diagram("sub", "proc", "vendre", "Sub"), status: "active" as const },
      { ...diagram("vide", null, "vendre", "Vide", 1), hasDiagram: false },
      {
        ...diagram("seul", null, "vendre", "Seul", 2),
        status: "active" as const,
      },
    ],
  };
  const tree = buildTree(map);
  const ids = (list: { id: string }[]) => list.map((p) => p.id);
  // Without a status every entry shows, with or without its diagram.
  expect(ids(inHierarchyOrder(tree))).toEqual([
    "macro",
    "proc",
    "sub",
    "vide",
    "seul",
  ]);
  // An entry without diagram has no status of its own: it stays above a match.
  expect(ids(inHierarchyOrder(tree, { status: "active" }))).toEqual([
    "macro",
    "proc",
    "sub",
    "seul",
  ]);
  expect(ids(inHierarchyOrder(tree, { status: "draft" }))).toEqual([]);
});
