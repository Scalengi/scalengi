// A layer is saved from its panel as a sequence of requests (name, position,
// types), each sent with the version the previous one returned.
import { describe, expect, it } from "vitest";
import type { InventoryLayers } from "@scalengi/contracts";
import { layerRequests } from "../src/features/inventory/LayerPanel.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const layers: InventoryLayers = {
  version: 7,
  canEdit: true,
  layers: [
    { id: id(1), label: "Métier", typeIds: [id(11)] },
    { id: id(2), label: "Applications", typeIds: [id(12), id(13)] },
  ],
};
const types = [{ id: id(11) }, { id: id(12) }, { id: id(13) }];

describe("layer panel requests", () => {
  it("sends nothing when the layer is unchanged", () => {
    expect(
      layerRequests(layers, types, {
        id: id(2),
        label: "Applications",
        position: 1,
        typeIds: new Set([id(12), id(13)]),
      }),
    ).toEqual([]);
  });

  it("renames, moves and changes the types of a layer, in this order", () => {
    expect(
      layerRequests(layers, types, {
        id: id(2),
        label: "Applications et données",
        position: 0,
        typeIds: new Set([id(11), id(12)]),
      }),
    ).toEqual([
      {
        path: `/api/v1/inventory/layers/${id(2)}`,
        body: { label: "Applications et données" },
      },
      { path: "/api/v1/inventory/layers", body: { ids: [id(2), id(1)] } },
      { path: `/api/v1/inventories/${id(11)}/layer`, body: { layerId: id(2) } },
      { path: `/api/v1/inventories/${id(13)}/layer`, body: { layerId: null } },
    ]);
  });

  it("creates a new layer at the end, then places it and gives it its types", () => {
    expect(
      layerRequests(layers, types, {
        id: id(3),
        label: "Données",
        position: 1,
        typeIds: new Set([id(13)]),
      }),
    ).toEqual([
      { path: `/api/v1/inventory/layers/${id(3)}`, body: { label: "Données" } },
      {
        path: "/api/v1/inventory/layers",
        body: { ids: [id(1), id(3), id(2)] },
      },
      { path: `/api/v1/inventories/${id(13)}/layer`, body: { layerId: id(3) } },
    ]);
  });
});
