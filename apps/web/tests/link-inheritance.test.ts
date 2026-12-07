import { expect, it } from "vitest";
import { addNode, createDocument } from "@scalengi/modeling/core";
import { inheritedLinks } from "../src/features/modeling/link-inheritance.js";
import { registry } from "../src/features/modeling/registry.js";

const target = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
it("an element inherits its containers' links, nearest first, without repeating its own", () => {
  let doc = addNode(
    createDocument("Héritage"),
    registry,
    "core:activity",
    { x: 0, y: 0 },
    "Pool",
  );
  doc = addNode(doc, registry, "core:activity", { x: 0, y: 200 }, "Couloir");
  doc = addNode(doc, registry, "core:activity", { x: 0, y: 400 }, "Tâche");
  const [pool, lane, task] = doc.nodes;
  doc = {
    ...doc,
    nodes: [
      pool!,
      { ...lane!, parentId: pool!.id },
      { ...task!, parentId: lane!.id },
    ],
  };
  const link = (elementId: string, n: number, label: string) => ({
    elementId,
    targetType: "process" as const,
    targetId: target(n),
    label,
  });
  const projection = {
    documentRevision: 1,
    responsibilityRevision: 1,
    linkRevision: 1,
    assignments: [],
    links: [
      link(pool!.id, 1, "Du pool"),
      link(pool!.id, 2, "Aussi sur le couloir"),
      link(lane!.id, 2, "Aussi sur le couloir"),
      link(task!.id, 3, "Propre"),
      link(pool!.id, 3, "Propre"),
    ],
  };
  const inherited = inheritedLinks(doc, registry, projection, task!.id);
  expect(inherited.map(({ link, from }) => [link.targetId, from])).toEqual([
    [target(2), "Couloir"],
    [target(1), "Pool"],
  ]);
  expect(inheritedLinks(doc, registry, projection, pool!.id)).toEqual([]);
  expect(inheritedLinks(doc, registry, null, task!.id)).toEqual([]);
});
