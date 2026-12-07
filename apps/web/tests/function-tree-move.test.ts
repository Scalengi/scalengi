// Business functions moved in their hierarchy (drag and drop or the panel).
import { describe, expect, it } from "vitest";
import type { BusinessRole } from "@scalengi/contracts";
import {
  canMoveFunction,
  childCounts,
  descendantIds,
  functionRows,
  functionTree,
  moveFunction,
  parentChoices,
} from "../src/features/settings/function-tree.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const role = (n: number, name: string, parent?: number): BusinessRole => ({
  id: id(n),
  name,
  parentId: parent ? id(parent) : null,
});
// Direction > (Finance > Comptabilité, Achats), Qualité.
const roles = [
  role(5, "Qualité"),
  role(3, "Comptabilité", 2),
  role(2, "Finance", 1),
  role(1, "Direction"),
  role(4, "Achats", 1),
];

describe("moving a business function", () => {
  it("lists every descendant, at any depth", () => {
    expect([...descendantIds(roles, id(1))].sort()).toEqual(
      [id(2), id(3), id(4)].sort(),
    );
    expect(descendantIds(roles, id(3)).size).toBe(0);
  });

  it("never loops on a cycle already stored", () => {
    const looped = [role(1, "A", 2), role(2, "B", 1)];
    expect([...descendantIds(looped, id(1))]).toEqual([id(2)]);
  });

  it("refuses a function under itself or one of its descendants", () => {
    expect(canMoveFunction(roles, id(1), id(1))).toBe(false);
    expect(canMoveFunction(roles, id(1), id(3))).toBe(false);
    expect(canMoveFunction(roles, id(2), id(3))).toBe(false);
  });

  it("refuses a move that changes nothing or an unknown target", () => {
    expect(canMoveFunction(roles, id(3), id(2))).toBe(false);
    expect(canMoveFunction(roles, id(1), null)).toBe(false);
    expect(canMoveFunction(roles, id(3), id(99))).toBe(false);
    expect(canMoveFunction(roles, id(99), null)).toBe(false);
  });

  it("accepts a move to another branch or to the top level", () => {
    expect(canMoveFunction(roles, id(3), id(5))).toBe(true);
    expect(canMoveFunction(roles, id(2), null)).toBe(true);
    expect(canMoveFunction(roles, id(5), id(3))).toBe(true);
  });

  it("moves the function with its whole branch", () => {
    const moved = moveFunction(roles, id(2), id(5));
    const all = new Set(moved.map((r) => r.id));
    expect(
      functionRows(functionTree(moved), all).map(
        (row) => `${"·".repeat(row.depth)}${row.role.name}`,
      ),
    ).toEqual([
      "Direction",
      "·Achats",
      "Qualité",
      "·Finance",
      "··Comptabilité",
    ]);
    // The previous state is kept for a rollback.
    expect(roles.find((r) => r.id === id(2))?.parentId).toBe(id(1));
  });

  it("offers as parents every function but itself and its branch, in tree order", () => {
    expect(
      parentChoices(roles, id(2)).map(
        ({ role: r, depth }) => `${"·".repeat(depth)}${r.name}`,
      ),
    ).toEqual(["Direction", "·Achats", "Qualité"]);
    expect(parentChoices(roles, null)).toHaveLength(5);
  });

  it("counts the direct children", () => {
    const counts = childCounts(roles);
    expect(counts.get(id(1))).toBe(2);
    expect(counts.get(id(2))).toBe(1);
    expect(counts.get(id(5))).toBeUndefined();
  });
});
