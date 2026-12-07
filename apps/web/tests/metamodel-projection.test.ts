import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { InventoryDefinition, InventoryObject } from "@scalengi/contracts";
import { viewRegistry } from "../src/features/renderers/public.js";
const date = "2026-10-13T00:00:00Z";
const attributes = [
  "title",
  "role",
  "text",
  "sentiment",
  "category",
  "group",
  "current",
  "target",
  "mapping",
  "code",
  "status",
  "progress",
].map((key) => ({
  id: randomUUID(),
  key,
  label: key,
  type: (["current", "target", "mapping", "progress"].includes(key)
    ? "number"
    : "text") as "number" | "text",
  required: false,
}));
const inventory: InventoryDefinition = {
  id: randomUUID(),
  name: "Référentiel réel",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes,
  version: 1,
  createdAt: date,
  updatedAt: date,
};
const item: InventoryObject = {
  id: randomUUID(),
  inventoryId: inventory.id,
  values: {
    title: "Transformation",
    role: "Architecte",
    text: "La recherche est rapide",
    sentiment: "Positif",
    category: "Recherche",
    group: "Métier",
    current: 2,
    target: 4,
    mapping: 3,
    code: "A",
    status: "En cours",
    progress: 35,
  },
  version: 1,
  createdAt: date,
  updatedAt: date,
};

// Reports and Views were removed from V1: only the renderers of the inventory
// metamodel and of the feedback verbatims remain.
describe("kept renderers", () => {
  it("offers only the metamodel and the verbatim cloud", () => {
    expect(
      viewRegistry
        .list()
        .map((view) => view.id)
        .sort(),
    ).toEqual(["si-metamodel", "verbatim-cloud"]);
    expect(viewRegistry.get("partition-view")).toBeUndefined();
    expect(item.values.title).toBe("Transformation");
  });
});

// A metamodel describes types and incoming links even before any business object exists.
describe("complete metamodel projection", () => {
  it("keeps isolated types, incoming relations and the configured target cardinality", async () => {
    const { prepareMetamodel } =
      await import("../src/features/inventory/metamodel-projection.js");
    const target = {
      ...inventory,
      id: randomUUID(),
      name: "Cible",
      attributes: [],
    };
    const isolated = {
      ...inventory,
      id: randomUUID(),
      name: "Sans objets",
      attributes: [],
    };
    const source = {
      ...inventory,
      attributes: [
        {
          id: randomUUID(),
          key: "target",
          label: "Cible requise",
          type: "relation" as const,
          required: true,
          relationInventoryId: target.id,
          relationCardinality: "single" as const,
        },
      ],
    };
    const result = prepareMetamodel([target, isolated, source], []);
    expect(
      result.configuration.sections
        .find((s) => s.id === "objectTypes")!
        .items.map((i) => i.id),
    ).toEqual([target.id, isolated.id, source.id]);
    expect(
      result.configuration.sections.find((s) => s.id === "relationTypes")!
        .items,
    ).toEqual([
      expect.objectContaining({
        sourceTypeId: source.id,
        targetTypeId: target.id,
        targetCardinality: "1",
      }),
    ]);
    expect(result.data.partitionItems).toEqual([]);
  });
  it("never inserts builtin example objects or relations to a missing type", async () => {
    const { prepareMetamodel } =
      await import("../src/features/inventory/metamodel-projection.js");
    const source = {
      ...inventory,
      attributes: [
        {
          id: randomUUID(),
          key: "hidden",
          label: "Absent",
          type: "relation" as const,
          required: false,
          relationInventoryId: randomUUID(),
          relationCardinality: "multiple" as const,
        },
      ],
    };
    const result = prepareMetamodel([source], []);
    expect(
      result.configuration.sections.find((s) => s.id === "relationTypes")!
        .items,
    ).toEqual([]);
    expect(result.configuration.exampleData).toBeUndefined();
    expect(
      result.configuration.sections.find((s) => s.id === "objectTypes")!.items,
    ).toHaveLength(1);
  });
  // The organization's own layers, in their order; other types fall back.
  it("draws the organization's layers in order and puts types without a layer in Other types", async () => {
    const { prepareMetamodel } =
      await import("../src/features/inventory/metamodel-projection.js");
    const [first, second, loose] = ["Usine", "Pilotage", "Libre"].map(
      (name): InventoryDefinition => ({
        ...inventory,
        id: randomUUID(),
        name,
        attributes: [],
      }),
    );
    const pilot = randomUUID(),
      plant = randomUUID();
    const result = prepareMetamodel(
      [first!, second!, loose!],
      [
        { id: pilot, label: "Pilotage", typeIds: [second!.id] },
        { id: plant, label: "Usine", typeIds: [first!.id] },
        { id: randomUUID(), label: "Vide", typeIds: [] },
      ],
    );
    const sections = result.configuration.sections;
    expect(
      sections.find((s) => s.id === "layers")!.items.map((i) => i.label),
    ).toEqual(["Pilotage", "Usine", "Autres types"]);
    expect(
      Object.fromEntries(
        sections
          .find((s) => s.id === "objectTypes")!
          .items.map((i) => [i.label, i.layerId]),
      ),
    ).toEqual({ Usine: plant, Pilotage: pilot, Libre: "custom" });
  });
});
