// An OData feed drives its inventory. The preview shows the attributes the
// inventory will take, the configuration no longer carries a hand-made mapping, and a
// fed inventory's items are read-only and say where they come from.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  inventoryDefinitionSchema,
  inventorySourceInputSchema,
  inventorySourcePreviewSchema,
  inventorySourceSchema,
  type InventoryDefinition,
} from "@scalengi/contracts";
import type { ApiClient } from "../src/shared/api.js";
import { SourcePreview } from "../src/features/inventory/InventorySource.js";
import { ObjectForm } from "../src/features/inventory/ObjectForm.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const api = { organizationId: id(1) } as unknown as ApiClient;
const now = "2026-12-04T10:00:00.000Z";
const inventory: InventoryDefinition = inventoryDefinitionSchema.parse({
  id: id(2),
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes: [
    { id: id(3), key: "Label", label: "Label", type: "text", required: false },
    { id: id(4), key: "Code", label: "Code", type: "text", required: true },
    { id: id(5), key: "Cost", label: "Cost", type: "number", required: false },
  ],
  createdAt: now,
  updatedAt: now,
  version: 3,
  fed: true,
});

describe("OData feed driving an inventory", () => {
  it("previews the derived attributes, title first, and the converted rows", () => {
    const preview = inventorySourcePreviewSchema.parse({
      attributes: [
        { key: "Label", label: "Label", type: "text", property: "Label" },
        { key: "Code", label: "Code", type: "text", property: "Code" },
        { key: "Active", label: "Active", type: "boolean", property: "Active" },
      ],
      rows: [{ key: "A1", values: { Label: "CRM", Code: "A1", Active: true } }],
      error: null,
    });
    const html = renderToStaticMarkup(<SourcePreview preview={preview} />);
    expect(html).toContain("Attributs que l’inventaire prendra du flux");
    expect(html).toContain("titre");
    expect(html).toContain("CRM");
    expect(html).toContain("Oui");
    expect(html.indexOf("Label")).toBeLessThan(html.indexOf("Active"));
  });

  it("no longer accepts a hand-made mapping and reports what connecting replaces", () => {
    const base = {
      serviceUrl: "https://feed.scalengi.invalid/svc/",
      authKind: "none",
      username: "",
      secret: null,
      entitySet: "Applications",
      keyProperty: "Code",
      schedule: "off",
      expectedVersion: null,
    };
    expect(inventorySourceInputSchema.safeParse(base).success).toBe(true);
    expect(
      inventorySourceInputSchema.safeParse({
        ...base,
        mapping: [{ property: "Label", attribute: "title" }],
      }).success,
    ).toBe(false);
    const state = inventorySourceSchema.parse({
      source: null,
      runs: [],
      impact: { objects: 12, linkedObjects: 3, attributes: 4 },
      manageable: true,
      canSync: true,
      encryption: true,
      external: false,
    });
    expect(state.impact.linkedObjects).toBe(3);
  });

  it("shows a fed item read-only and says it changes at the source", () => {
    const html = renderToStaticMarkup(
      <ObjectForm
        api={api}
        inventory={inventory}
        item={{
          id: id(9),
          inventoryId: inventory.id,
          values: { Label: "CRM", Code: "A1", Cost: 300 },
          createdAt: now,
          updatedAt: now,
          version: 1,
          source: { key: "A1", missing: false },
        }}
        locked={inventory.attributes.map((a) => a.key)}
        canEdit={false}
        onSaved={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain(
      "Cet élément vient du flux OData : il se modifie à la source, pas ici.",
    );
    expect(html).toContain("Cost · OData");
    expect(html).not.toContain("Consultation du référentiel");
  });
});
