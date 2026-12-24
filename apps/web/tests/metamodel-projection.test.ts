import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type {
  InventoryDefinition,
  InventoryRelationInput,
} from "@scalengi/contracts";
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

const relation = (
  sourceTypeId: string,
  targetTypeId: string,
  update: Partial<InventoryRelationInput> = {},
): InventoryRelationInput => ({
  id: randomUUID(),
  key: "uses",
  sourceTypeId,
  targetTypeId,
  forwardLabel: "utilise",
  reverseLabel: "est utilisé par",
  description: "",
  targetsPerSource: "multiple",
  sourcesPerTarget: "multiple",
  targetRequired: false,
  sourceRequired: false,
  symmetric: false,
  acyclic: false,
  ...update,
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
    const source = { ...inventory, attributes: [] };
    const uses = relation(source.id, target.id, {
      targetsPerSource: "single",
      targetRequired: true,
    });
    const result = prepareMetamodel([target, isolated, source], [], [uses]);
    expect(result.objectTypes.map((i) => i.id)).toEqual([
      target.id,
      isolated.id,
      source.id,
    ]);
    expect(result.relationTypes).toEqual([
      expect.objectContaining({
        sourceTypeId: source.id,
        targetTypeId: target.id,
        label: "utilise",
        reverseLabel: "est utilisé par",
        sourceCardinality: "0..*",
        targetCardinality: "1",
      }),
    ]);
  });
  it("never inserts builtin example objects or relations to a missing type", async () => {
    const { prepareMetamodel } =
      await import("../src/features/inventory/metamodel-projection.js");
    const result = prepareMetamodel(
      [inventory],
      [],
      [relation(inventory.id, randomUUID())],
    );
    expect(result.relationTypes).toEqual([]);
    expect(result.objectTypes).toHaveLength(1);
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
    expect(result.layers.map((i) => i.label)).toEqual([
      "Pilotage",
      "Usine",
      "Autres types",
    ]);
    expect(
      Object.fromEntries(result.objectTypes.map((i) => [i.label, i.layerId])),
    ).toEqual({ Usine: plant, Pilotage: pilot, Libre: "custom" });
  });
});
