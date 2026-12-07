import { describe, expect, it } from "vitest";
import type { InventoryDefinition } from "@scalengi/contracts";
import {
  emptyListState,
  inventoryHash,
  parseInventoryHash,
  visibleColumns,
} from "../src/features/inventory/list-state.js";
import {
  listFields,
  operators,
} from "../src/features/inventory/list-fields.js";

const inventory = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  version: 1,
  createdAt: "2026-11-17T00:00:00Z",
  updatedAt: "2026-11-17T00:00:00Z",
  attributes: [
    { id: "a", key: "title", label: "Titre", type: "text", required: true },
    { id: "b", key: "cost", label: "Coût", type: "number", required: false },
    {
      id: "c",
      key: "critical",
      label: "Critique",
      type: "boolean",
      required: false,
    },
    {
      id: "d",
      key: "owner",
      label: "Responsable",
      type: "relation",
      required: false,
    },
    {
      id: "e",
      key: "notes",
      label: "Notes",
      type: "long_text",
      required: false,
    },
  ],
} as InventoryDefinition;

describe("inventory list state in the URL", () => {
  it("round-trips filters, sort, columns, search and view", () => {
    const state = {
      ...emptyListState(),
      search: "crm « été »",
      filters: [
        {
          field: "cost",
          op: "between" as const,
          value: [1, 2] as [number, number],
        },
      ],
      match: "any" as const,
      sort: [{ field: "title", direction: "desc" as const }],
      columns: ["cost", "updatedAt"],
      viewId: "22222222-2222-4222-8222-222222222222",
    };
    const hash = inventoryHash(inventory.id, "object-1", state);
    expect(hash.startsWith(`#inventory/${inventory.id}/object-1?l=`)).toBe(
      true,
    );
    expect(parseInventoryHash(hash)).toEqual({
      inventoryId: inventory.id,
      objectId: "object-1",
      state,
    });
  });
  it("keeps plain links plain and ignores an unreadable state", () => {
    expect(inventoryHash(inventory.id, undefined, emptyListState())).toBe(
      `#inventory/${inventory.id}`,
    );
    expect(
      parseInventoryHash(`#inventory/${inventory.id}?l=%%%`).state,
    ).toEqual(emptyListState());
    const invalid = btoa(
      JSON.stringify({ filters: [{ field: "x", op: "nope" }] }),
    );
    expect(parseInventoryHash(`#inventory/x?l=${invalid}`).state).toEqual(
      emptyListState(),
    );
  });
  it("shows three columns after the title by default, else the chosen ones", () => {
    expect(visibleColumns(inventory, emptyListState())).toEqual([
      "cost",
      "critical",
      "owner",
    ]);
    expect(
      visibleColumns(inventory, {
        ...emptyListState(),
        columns: ["notes", "gone", "createdAt"],
      }),
    ).toEqual(["notes", "createdAt"]);
  });
  it("offers the operators the API accepts for each field type", () => {
    const fields = listFields(inventory, (key) => key);
    expect(fields.map((f) => f.kind)).toEqual([
      "text",
      "number",
      "boolean",
      "relation",
      "text",
      "date",
      "date",
    ]);
    expect(operators.relation).toEqual(["includes_any", "empty", "not_empty"]);
    expect(operators.date).toEqual(["before", "after"]);
  });
});
