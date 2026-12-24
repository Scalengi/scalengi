// In a diagram, a linked inventory object opens read-only in the properties
// panel instead of navigating to the inventory page. These tests read the loader
// (read routes, rights, links) and the panel's static markup.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError, type ApiClient } from "../src/shared/api.js";
import {
  InventoryObjectProperties,
  InventoryObjectStack,
  loadInventoryObject,
} from "../src/features/modeling/InventoryObjectProperties.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = "2026-12-05T10:00:00.000Z";
const definition = (
  n: number,
  name: string,
  attributes: Record<string, unknown>[],
) => ({
  id: id(n),
  name,
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes,
  createdAt: now,
  updatedAt: now,
  version: 1,
});
const applications = definition(1, "Applications", [
  { id: id(11), key: "title", label: "Nom", type: "text", required: true },
  { id: id(12), key: "cost", label: "Coût", type: "number", required: false },
  {
    id: id(13),
    key: "servers",
    label: "Serveurs",
    type: "relation",
    required: false,
    relationInventoryId: id(2),
    relationCardinality: "multiple",
  },
]);
const servers = definition(2, "Serveurs", [
  { id: id(21), key: "title", label: "Nom", type: "text", required: true },
]);
const object = (inventory: string, n: number, values: object) => ({
  id: id(n),
  inventoryId: inventory,
  values,
  createdAt: now,
  updatedAt: now,
  version: 1,
});
const group = (
  label: string,
  typeId: string,
  total: number,
  links: { id: string; name: string }[],
) => ({
  relationId: id(13),
  direction: "forward",
  label,
  forwardLabel: label,
  description: "",
  typeId,
  typeName: "Serveurs",
  multiple: true,
  required: false,
  editable: false,
  total,
  links,
});
const objects: Record<string, object> = {
  [`${id(1)}/${id(100)}`]: object(id(1), 100, {
    title: "Maintenance prédictive",
    cost: 1200.5,
    servers: [id(200), id(201)],
  }),
  [`${id(1)}/${id(100)}/links`]: {
    groups: [
      group("hébergée par", id(2), 2, [{ id: id(200), name: "SRV-01" }]),
      group("utilisée par", id(3), 0, []),
    ],
  },
};

/** A fake API answering the two read routes; anything else is a 404. */
const fakeApi = (refuse = new Set<string>()) => {
  const calls: string[] = [];
  const api = {
    request: async (
      path: string,
      schema: { parse: (value: unknown) => unknown },
    ) => {
      calls.push(path);
      if (path === "/api/v1/inventories")
        return schema.parse({
          inventories: [applications, servers],
          canEdit: false,
        });
      const key = path
        .replace("/api/v1/inventories/", "")
        .replace("/objects/", "/");
      if (refuse.has(key)) throw new ApiError("forbidden", 403);
      const found = objects[key];
      if (!found) throw new ApiError("not_found", 404);
      return schema.parse(found);
    },
  } as unknown as Pick<ApiClient, "request">;
  return { api, calls };
};
const signal = new AbortController().signal;

describe("inventory object properties in the diagram", () => {
  it("loads the object with its metamodel labels and links by sentence", async () => {
    const { api, calls } = fakeApi();
    const loaded = await loadInventoryObject(
      api,
      { inventoryId: id(1), objectId: id(100) },
      true,
      signal,
    );
    expect(loaded.status).toBe("ready");
    if (loaded.status !== "ready") return;
    expect(loaded.inventory.attributes.map((a) => a.label)).toEqual([
      "Nom",
      "Coût",
      "Serveurs",
    ]);
    expect(loaded.item.values.title).toBe("Maintenance prédictive");
    // Relations without a link are left out; links the server did not list are counted.
    expect(loaded.relations.map((g) => [g.label, g.links])).toEqual([
      ["hébergée par", [{ id: id(200), name: "SRV-01" }]],
    ]);
    expect(loaded.hidden).toBe(1);
    // Only existing read routes are used.
    expect(
      calls.every(
        (path) =>
          path === "/api/v1/inventories" ||
          /^\/api\/v1\/inventories\/[\w-]+\/objects\/[\w-]+(\/links)?$/.test(
            path,
          ),
      ),
    ).toBe(true);
  });

  it("says the object is not accessible when the read is refused or rights are missing", async () => {
    const { api, calls } = fakeApi(new Set([`${id(1)}/${id(100)}`]));
    expect(
      await loadInventoryObject(
        api,
        { inventoryId: id(1), objectId: id(100) },
        true,
        signal,
      ),
    ).toEqual({ status: "denied" });
    const none = fakeApi();
    expect(
      await loadInventoryObject(
        none.api,
        { inventoryId: id(1), objectId: id(100) },
        false,
        signal,
      ),
    ).toEqual({ status: "denied" });
    expect(none.calls).toEqual([]);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("shows the element first, then the object panel with a way back and a read-only badge", () => {
    const stack = renderToStaticMarkup(
      <InventoryObjectStack
        api={{} as ApiClient}
        elementLabel="Planifier la maintenance"
      >
        {() => <p>element properties</p>}
      </InventoryObjectStack>,
    );
    expect(stack).toContain("element properties");
    const panel = renderToStaticMarkup(
      <InventoryObjectProperties
        api={{} as ApiClient}
        target={{
          inventoryId: id(1),
          objectId: id(100),
          label: "Maintenance prédictive",
        }}
        backLabel="Planifier la maintenance"
        onBack={() => undefined}
        onOpen={() => undefined}
      />,
    );
    expect(panel).toContain("Retour à Planifier la maintenance");
    expect(panel).toContain("Maintenance prédictive");
    expect(panel).toContain("Lecture seule");
    expect(panel).not.toContain("href=");
  });
});
