import { bundledLibraries } from "@scalengi/modeling/libraries";
import { expect, it } from "vitest";
import { addNode, createDocument } from "@scalengi/modeling/core";
import { registry } from "../src/features/modeling/registry.js";
import { presentationSteps } from "../src/features/modeling/presentation.js";
it("navigates branches and cycles by native IDs without duplicating edges or following missing endpoints", () => {
  let document = createDocument("Parcours");
  for (const x of [0, 400, 800])
    document = addNode(document, registry, "core:activity", { x, y: 0 });
  const [a, b, c] = document.nodes.map((node) => node.id) as [
    string,
    string,
    string,
  ];
  const edges = [
    [a, b],
    [a, c],
    [a, b],
    [c, a],
    [a, "missing"],
  ].map(([sourceNodeId, targetNodeId], index) => ({
    id: `edge-${index}`,
    sourceNodeId: sourceNodeId!,
    targetNodeId: targetNodeId!,
    kind: "flow",
    label: "",
    properties: {},
  }));
  const steps = presentationSteps({ ...document, edges }, registry);
  expect(steps.map((step) => step.id)).toEqual([a, b, c]);
  expect(steps[0]?.next).toEqual([b, c]);
  expect(steps[2]?.next).toEqual([a]);
  expect(steps[1]?.previous).toEqual([a]);
  expect(steps[0]?.fallbackNext).toBe(b);
  expect(steps[2]?.fallbackNext).toBeNull();
});
it("excludes containers from steps and ignores connectors to them while keeping the order of disconnected activities", () => {
  let document = createDocument("Parcours");
  document = addNode(document, registry, "core:activity", { x: 0, y: 0 });
  const container = bundledLibraries
    .flatMap((library) => library.shapes)
    .find((shape) => shape.container);
  expect(container).toBeDefined();
  document = addNode(document, registry, container!.id, { x: 400, y: 0 });
  document = addNode(document, registry, "core:activity", { x: 800, y: 0 });
  const steps = presentationSteps(document, registry);
  expect(steps).toHaveLength(2);
  expect(steps[1]?.fallbackPrevious).toBe(steps[0]?.id);
  expect(steps.every((step) => step.next.length === 0)).toBe(true);
  expect(presentationSteps(createDocument("Vide"), registry)).toEqual([]);
});
