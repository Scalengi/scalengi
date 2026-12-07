import { expect, it } from "vitest";
import { KeyedStore } from "../src/shared/keyed-store.js";
import { canvasBadges } from "../src/features/modeling/canvas-badges.js";
import { addNode, createDocument } from "@scalengi/modeling/core";
import { registry } from "../src/features/modeling/registry.js";
it("preserves snapshots and only wakes the changed occurrence among 5000 subscribers", () => {
  const store = new KeyedStore<readonly string[]>([]),
    calls = new Map<string, number>();
  const input = new Map<string, readonly string[]>(
    Array.from({ length: 5000 }, (_, i) => [String(i), ["one"]]),
  );
  store.replace(input, JSON.stringify, (v) => v);
  for (const key of input.keys())
    store.subscribe(key, () => calls.set(key, (calls.get(key) ?? 0) + 1));
  const stable = store.get("12");
  store.replace(input, JSON.stringify, (v) => v);
  expect(calls.size).toBe(0);
  input.set("10", ["two"]);
  store.replace(input, JSON.stringify, (v) => v);
  expect([...calls]).toEqual([["10", 1]]);
  expect(store.get("12")).toBe(stable);
  store.clear();
  expect(store.get("10")).toEqual([]);
});
it("groups inherited RACI and authorized process links without changing native content", () => {
  let doc = addNode(
    createDocument("Badges"),
    registry,
    "core:activity",
    { x: 0, y: 0 },
    "Parent",
  );
  doc = addNode(doc, registry, "core:activity", { x: 300, y: 0 }, "Enfant");
  const parent = doc.nodes[0]!,
    child = { ...doc.nodes[1]!, parentId: parent.id };
  doc = { ...doc, nodes: [parent, child] };
  const before = JSON.stringify(doc);
  const projection = {
    documentRevision: 1,
    responsibilityRevision: 1,
    linkRevision: 1,
    assignments: [
      {
        type: "executor" as const,
        subjectType: "user" as const,
        subjectId: "00000000-0000-4000-8000-000000000001",
        label: "Alice",
        elementId: parent.id,
        inheritedFrom: null,
      },
    ],
    links: [
      {
        elementId: child.id,
        targetType: "process" as const,
        targetId: "00000000-0000-4000-8000-000000000002",
        label: "Préparer",
        catalogId: "00000000-0000-4000-8000-000000000003",
      },
    ],
  };
  const badges = canvasBadges(doc, projection).get(child.id)!;
  expect(badges[0]!.label).toContain("Alice (hérité)");
  expect(badges[1]!.placement).toBe("bottom-left");
  expect(badges[1]!.targetId).toBe(projection.links[0]!.targetId);
  expect(JSON.stringify(doc)).toBe(before);
});
