// Relations of the metamodel: how they are read from each type, what the panel sends, and
// which links an object record adds or removes.
import { describe, expect, it } from "vitest";
import type {
  InventoryDefinition,
  InventoryRelationInput,
} from "@scalengi/contracts";
import {
  createRelation,
  groupKey,
  incomplete,
  linkChanges,
  relationInput,
  relationsOf,
  swapDirection,
  type LinkGroup,
} from "../src/features/inventory/model/relations.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const type = (n: number, name: string, keys: string[] = []) => ({
  id: id(n),
  name,
  attributes: keys.map((key, index): InventoryDefinition["attributes"][0] => ({
    id: id(n * 100 + index),
    key,
    label: key,
    type: "text",
    required: false,
  })),
});
const application = type(1, "Application", ["title", "uses_component"]);
const component = type(2, "Component");
const types = [application, component];
const draft = (
  update: Partial<InventoryRelationInput> = {},
): InventoryRelationInput => ({
  ...createRelation(types),
  forwardLabel: "uses",
  reverseLabel: "is used by",
  ...update,
});

describe("relations of the metamodel", () => {
  it("reads a relation from both types, and once when it reads the same both ways", () => {
    const uses = draft();
    const parent = draft({ targetTypeId: id(1) });
    const peer = draft({
      targetTypeId: id(1),
      symmetric: true,
      reverseLabel: null,
    });
    const sides = (typeId: string) =>
      relationsOf(typeId, [uses, parent, peer]).map((s) => [
        s.relation.id,
        s.reverse,
      ]);
    expect(sides(id(1))).toEqual([
      [uses.id, false],
      [parent.id, false],
      [peer.id, false],
      [parent.id, true],
    ]);
    expect(sides(id(2))).toEqual([[uses.id, true]]);
  });

  it("asks for the opposite text only when there is one to write", () => {
    expect(incomplete(draft())).toBe(false);
    expect(incomplete(draft({ reverseLabel: null }))).toBe(true);
    expect(incomplete(draft({ reverseLabel: null, symmetric: true }))).toBe(
      false,
    );
  });

  it("chooses a free key from the text, then never changes it", () => {
    expect(relationInput(draft(), types).key).toBe("uses_component_2");
    expect(
      relationInput(draft({ key: "kept", forwardLabel: "other" }), types).key,
    ).toBe("kept");
  });

  it("sends only the fields of the relation, not what the server adds", () => {
    const stored = { ...draft(), version: 3, links: 2, createdAt: "" };
    const sent = relationInput(stored, types);
    expect(Object.keys(sent).sort()).toEqual(Object.keys(draft()).sort());
  });

  it("drops the options of a same-type relation when the types differ", () => {
    const sent = relationInput(
      draft({ symmetric: true, acyclic: true }),
      types,
    );
    expect(sent).toMatchObject({
      symmetric: false,
      acyclic: false,
      reverseLabel: "is used by",
    });
  });

  it("sends one text and equal rules for a relation that reads the same both ways", () => {
    const sent = relationInput(
      draft({
        targetTypeId: id(1),
        symmetric: true,
        acyclic: true,
        targetsPerSource: "single",
        targetRequired: true,
      }),
      types,
    );
    expect(sent).toMatchObject({
      reverseLabel: null,
      acyclic: false,
      sourcesPerTarget: "single",
      sourceRequired: true,
    });
  });

  it("swaps types, texts and rules together", () => {
    const relation = draft({
      targetsPerSource: "single",
      targetRequired: true,
    });
    const swapped = swapDirection(relation);
    expect(swapped).toMatchObject({
      sourceTypeId: id(2),
      targetTypeId: id(1),
      forwardLabel: "is used by",
      reverseLabel: "uses",
      sourcesPerTarget: "single",
      targetsPerSource: "multiple",
      sourceRequired: true,
      targetRequired: false,
    });
    expect(swapDirection(swapped)).toEqual(relation);
  });
});

describe("links of an object record", () => {
  const group: LinkGroup = {
    relationId: id(9),
    direction: "reverse",
    label: "is used by",
    forwardLabel: "uses",
    description: "",
    typeId: id(1),
    typeName: "Application",
    multiple: true,
    required: false,
    editable: true,
    // The server lists the first links only: the others are never touched.
    total: 40,
    links: [
      { id: id(50), name: "A" },
      { id: id(51), name: "B" },
    ],
  };
  it("sends only what changed", () => {
    expect(linkChanges([group], {})).toEqual({ add: [], remove: [] });
    const side = { relationId: id(9), direction: "reverse" };
    expect(
      linkChanges([group], {
        [groupKey(group)]: [
          { id: id(51), name: "B" },
          { id: id(52), name: "C" },
        ],
      }),
    ).toEqual({
      add: [{ ...side, objectId: id(52) }],
      remove: [{ ...side, objectId: id(50) }],
    });
  });
});
