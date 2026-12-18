// Typed fields per attribute type, attribute groups and a save bar that only
// shows with unsaved changes. These tests read the pure model helpers and the object
// sheet's static markup (fields, sections, bar, read-only values).
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  inventoryDefinitionInputSchema,
  inventoryDefinitionSchema,
  inventoryObjectSchema,
  type InventoryDefinition,
} from "@scalengi/contracts";
import type { ApiClient } from "../src/shared/api.js";
import { ObjectForm } from "../src/features/inventory/ObjectForm.js";
import {
  choiceLabels,
  formatDateValue,
  getItemTitle,
  groupAttributes,
  isWebAddress,
  sameValues,
} from "../src/features/inventory/model/public.js";
import { listFields } from "../src/features/inventory/list-fields.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const api = { organizationId: id(1) } as unknown as ApiClient;
const now = "2026-12-05T10:00:00.000Z";
const general = id(90);
const lifecycle = id(91);
const inventory: InventoryDefinition = inventoryDefinitionSchema.parse({
  id: id(2),
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributeGroups: [
    { id: lifecycle, label: "Cycle de vie" },
    { id: general, label: "Général" },
    { id: id(92), label: "Vide" },
  ],
  attributes: [
    {
      id: id(3),
      key: "title",
      label: "Nom",
      type: "text",
      required: true,
      groupId: general,
    },
    {
      id: id(4),
      key: "status",
      label: "Statut",
      type: "choice",
      required: false,
      choiceCardinality: "single",
      options: [
        { id: id(40), label: "Actif" },
        { id: id(41), label: "Retiré" },
      ],
      groupId: lifecycle,
    },
    {
      id: id(5),
      key: "since",
      label: "Mise en service",
      type: "date",
      required: false,
      groupId: lifecycle,
    },
    { id: id(6), key: "site", label: "Site", type: "url", required: false },
    {
      id: id(7),
      key: "critical",
      label: "Critique",
      type: "boolean",
      required: false,
    },
    {
      id: id(8),
      key: "tags",
      label: "Étiquettes",
      type: "choice",
      required: false,
      choiceCardinality: "multiple",
      options: [
        { id: id(80), label: "RH" },
        { id: id(81), label: "Finance" },
      ],
    },
  ],
  createdAt: now,
  updatedAt: now,
  version: 2,
});
const item = inventoryObjectSchema.parse({
  id: id(100),
  inventoryId: id(2),
  values: {
    title: "CRM",
    status: id(40),
    since: "2024-03-15",
    site: "https://crm.example.com",
    critical: true,
    tags: [id(81), id(80)],
  },
  createdAt: now,
  updatedAt: now,
  version: 4,
});
const render = (props: Partial<Parameters<typeof ObjectForm>[0]> = {}) =>
  renderToStaticMarkup(
    <ObjectForm
      api={api}
      inventory={inventory}
      item={item}
      canEdit
      onSaved={() => undefined}
      onCancel={() => undefined}
      {...props}
    />,
  );

describe("attribute groups", () => {
  it("orders sections by group, drops empty groups and keeps the rest last", () => {
    const sections = groupAttributes(inventory);
    expect(sections.map((s) => s.label)).toEqual([
      "Cycle de vie",
      "Général",
      null,
    ]);
    expect(sections[0]!.attributes.map((a) => a.key)).toEqual([
      "status",
      "since",
    ]);
    expect(sections[2]!.attributes.map((a) => a.key)).toEqual([
      "site",
      "critical",
      "tags",
    ]);
  });

  it("puts every attribute in one default section without groups", () => {
    const plain = { ...inventory, attributeGroups: undefined };
    const sections = groupAttributes(plain);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.id).toBeNull();
    expect(sections[0]!.attributes).toHaveLength(6);
  });

  it("keeps definitions written before groups valid", () => {
    const earlier = inventoryDefinitionInputSchema.safeParse({
      id: id(2),
      name: "Old",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        { id: id(3), key: "title", label: "Nom", type: "text", required: true },
      ],
    });
    expect(earlier.success).toBe(true);
  });
});

describe("typed values", () => {
  it("reads choices, dates and links", () => {
    const tags = inventory.attributes.find((a) => a.key === "tags")!;
    expect(choiceLabels(tags, [id(81), id(80)])).toEqual(["RH", "Finance"]);
    expect(choiceLabels(tags, null)).toEqual([]);
    expect(formatDateValue("2024-03-15", "fr")).toBe("15 mars 2024");
    expect(formatDateValue("not a date", "fr")).toBe("not a date");
    expect(isWebAddress("https://crm.example.com/a?b=1")).toBe(true);
    expect(isWebAddress("javascript:alert(1)")).toBe(false);
  });

  it("titles an object by its choice label when the title is a choice", () => {
    const byStatus = {
      attributes: [inventory.attributes[1]!],
    };
    expect(getItemTitle(item, byStatus)).toBe("Actif");
  });

  it("treats empty and absent values alike when comparing drafts", () => {
    expect(sameValues({ a: "", b: [] }, {})).toBe(true);
    expect(sameValues({ a: null }, { a: "" })).toBe(true);
    expect(sameValues({ a: "x" }, {})).toBe(false);
    expect(sameValues({ a: [id(1), id(2)] }, { a: [id(2), id(1)] })).toBe(
      false,
    );
  });

  it("lists choices as filterable, unsorted fields and dates as text", () => {
    const fields = listFields(inventory, (key) => key);
    const status = fields.find((f) => f.key === "status")!;
    expect(status.kind).toBe("relation");
    expect(status.target).toBeUndefined();
    expect(status.options).toHaveLength(2);
    expect(fields.find((f) => f.key === "since")!.kind).toBe("text");
    expect(fields.find((f) => f.key === "site")!.kind).toBe("text");
  });
});

describe("object sheet", () => {
  it("shows the groups as collapsible sections with typed fields", () => {
    const html = render();
    expect(html).toContain("Cycle de vie");
    expect(html).toContain("Autres attributs");
    expect(html).not.toContain(">Vide<");
    // A section heading is a disclosure button, open by default.
    expect(html).toMatch(/class="field-section"[^>]*data-expanded="true"/);
    expect(html).toContain('slot="trigger"');
    // Date picker, switch, single and multiple choice, link to open.
    expect(html).toContain("typed-field-date");
    expect(html).toContain('role="switch"');
    expect(html).toContain("Actif");
    expect(html).toContain("Finance");
    expect(html).toContain('href="https://crm.example.com"');
  });

  it("hides the save bar until something changes", () => {
    const html = render();
    expect(html).not.toContain("object-save-bar");
    expect(html).not.toContain("data-dirty");
  });

  it("shows the save bar for a new object", () => {
    const html = render({ item: undefined });
    expect(html).toContain("object-save-bar");
    expect(html).toContain("Enregistrer");
    expect(html).toContain("Annuler");
  });

  it("shows typed read-only values without fields or save bar", () => {
    const html = render({ canEdit: false });
    expect(html).not.toContain("<input");
    expect(html).not.toContain("object-save-bar");
    expect(html).toContain("15 mars 2024");
    expect(html).toContain('<span class="object-value-chip">RH</span>');
    expect(html).toContain('<span class="object-value-chip">Actif</span>');
    expect(html).toContain('href="https://crm.example.com"');
    expect(html).toContain("Oui");
  });
});

describe("field library boundary (ADR 0040)", () => {
  it("is imported by shared/fields only", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = new URL("../src", import.meta.url).pathname;
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? files(join(dir, entry.name))
          : /\.tsx?$/.test(entry.name)
            ? [join(dir, entry.name)]
            : [],
      );
    const offenders = files(root).filter(
      (file) =>
        !file.includes("/shared/fields/") &&
        !file.includes("/shared/overlays/") &&
        /from "(react-aria|react-aria-components|@internationalized\/date)"/.test(
          readFileSync(file, "utf8"),
        ),
    );
    expect(offenders).toEqual([]);
  });
});
