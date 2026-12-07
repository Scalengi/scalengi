import { expect, it } from "vitest";
import {
  addNode,
  createDocument,
  semanticIssues,
  type DiagramDocument,
} from "@scalengi/modeling/core";
import { noModelingGuidance } from "@scalengi/contracts";
import {
  freeRegistry,
  guidedRegistry,
  registry,
} from "../src/features/modeling/registry.js";

// Each library's notation rules follow the organization's guidance.
function linked(shapes: [string, string], properties = {}): DiagramDocument {
  let document = createDocument("Guidance");
  document = addNode(document, registry, shapes[0], { x: 0, y: 0 }, "1");
  document = addNode(document, registry, shapes[1], { x: 0, y: 200 }, "2");
  const [a, b] = document.nodes;
  return {
    ...document,
    edges: [
      {
        id: "e",
        sourceNodeId: a!.id,
        targetNodeId: b!.id,
        kind: "default",
        label: "",
        properties,
      },
    ],
  };
}
const codes = (document: DiagramDocument, r = registry) =>
  semanticIssues(document, r).map((issue) => issue.code);

it("turns each library's rules on or off without touching the others", () => {
  const steps = linked(["grafcet:step", "grafcet:step"]);
  const generalization = linked(["uml:class", "uml:interface"], {
    "uml:relationship": "Generalization",
  });
  expect(codes(steps)).toContain("grafcet-link");
  expect(codes(generalization)).toContain("uml-generalization-kind");
  const grafcetOnly = guidedRegistry({ ...noModelingGuidance, grafcet: true });
  expect(codes(steps, grafcetOnly)).toContain("grafcet-link");
  expect(codes(generalization, grafcetOnly)).toEqual([]);
  expect(codes(steps, freeRegistry)).toEqual([]);
  expect(codes(generalization, freeRegistry)).toEqual([]);
  // Same choice, same registry: the editor does not rebuild it on each render.
  expect(guidedRegistry({ ...noModelingGuidance, grafcet: true })).toBe(
    grafcetOnly,
  );
  // Shapes and relation types stay available.
  expect(freeRegistry.get("grafcet:step")?.title).toBe(
    registry.get("grafcet:step")?.title,
  );
});
