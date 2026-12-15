import { expect, it } from "vitest";
import { addNode, createDocument } from "@scalengi/modeling/core";
import { canvasBadges } from "../src/features/modeling/canvas-badges.js";
import {
  externalLinkHost,
  externalLinkHref,
  parentLinkHref,
  processLinkHref,
} from "../src/features/modeling/ElementLinks.js";
import { registry } from "../src/features/modeling/registry.js";

const target = "00000000-0000-4000-8000-000000000002";
it("a diagram link naming an element opens the diagram on it, unless the element is gone", () => {
  expect(
    processLinkHref({
      targetType: "process",
      targetId: target,
      targetElementId: "node a/1",
    }),
  ).toBe(`#modeling/${target}?returnTo=%23processes&element=node%20a%2F1`);
  expect(
    processLinkHref({
      targetType: "process",
      targetId: target,
      targetElementId: "gone",
      targetElementMissing: true,
    }),
  ).toBe(`#modeling/${target}?returnTo=%23processes`);
  expect(processLinkHref({ targetType: "process", targetId: target })).toBe(
    `#modeling/${target}?returnTo=%23processes`,
  );
});
it("business and parent links carry the organization of the diagram showing them", () => {
  const organization = "00000000-0000-4000-8000-0000000000aa";
  expect(
    processLinkHref(
      { targetType: "process", targetId: target, targetElementId: "a" },
      organization,
    ),
  ).toBe(
    `#modeling/${target}?returnTo=%23processes&element=a&organizationId=${organization}`,
  );
  expect(
    processLinkHref(
      { targetType: "inventory", targetId: target, inventoryId: "inv" },
      organization,
    ),
  ).toBe(`#inventory/inv/${target}?organizationId=${organization}`);
  expect(
    parentLinkHref(
      {
        processId: target,
        elementId: "node a/1",
      } as Parameters<typeof parentLinkHref>[0],
      organization,
    ),
  ).toBe(
    `#modeling/${target}?returnTo=%23processes&element=node%20a%2F1&organizationId=${organization}`,
  );
});
it("a single diagram badge carries the linked element; several links or a removed element do not", () => {
  let doc = addNode(
    createDocument("Badges"),
    registry,
    "core:activity",
    { x: 0, y: 0 },
    "Source",
  );
  doc = addNode(doc, registry, "core:activity", { x: 300, y: 0 }, "Autre");
  const [one, two] = doc.nodes;
  const link = (elementId: string, extra: object) => ({
    elementId,
    targetType: "process" as const,
    targetId: target,
    label: "Préparer",
    ...extra,
  });
  const badges = canvasBadges(doc, {
    documentRevision: 1,
    responsibilityRevision: 1,
    linkRevision: 1,
    assignments: [],
    links: [
      link(one!.id, {
        targetElementId: "el-1",
        targetElementLabel: "Emballer",
      }),
      link(two!.id, { targetElementId: "el-2", targetElementMissing: true }),
    ],
  });
  expect(badges.get(one!.id)?.[0]?.targetElementId).toBe("el-1");
  expect(badges.get(two!.id)?.[0]?.targetElementId).toBeUndefined();
});
it("external links open web addresses only, and their badge shows the list even for one link", () => {
  expect(externalLinkHref("https://example.org/a")).toBe(
    "https://example.org/a",
  );
  for (const refused of ["javascript:alert(1)", "data:text/html,x", undefined])
    expect(externalLinkHref(refused)).toBeUndefined();
  expect(externalLinkHost("https://docs.example.org/a?b")).toBe(
    "docs.example.org",
  );
  expect(externalLinkHost("not an address")).toBe("");
  const doc = addNode(
    createDocument("Badges"),
    registry,
    "core:activity",
    { x: 0, y: 0 },
    "Source",
  );
  const id = doc.nodes[0]!.id;
  const [badge] = canvasBadges(doc, {
    documentRevision: 1,
    responsibilityRevision: 1,
    linkRevision: 1,
    assignments: [],
    links: [
      {
        elementId: id,
        targetType: "external",
        targetId: target,
        label: "Guide",
        url: "https://example.org/a",
      },
    ],
  }).get(id)!;
  expect(badge).toMatchObject({ type: "external", count: 1 });
  expect(badge!.targetId).toBeUndefined();
});
