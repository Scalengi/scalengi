// A catalogue entry may exist without a diagram. It reads like the other
// cards, without "Ouvrir" nor status; its diagram is created from its record only.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CatalogDetail, ProcessContext } from "@scalengi/contracts";
import { processCreationInputSchema } from "@scalengi/contracts";
import type { ApiClient } from "../src/shared/api.js";
import { AccessContext } from "../src/shared/access.js";
import { buildTree } from "../src/shared/catalog-tree.js";
import { CatalogShelves } from "../src/features/catalog/CatalogShelves.js";
import { DiagramCreation } from "../src/features/catalog/DiagramCreation.js";
import { EntryRecord } from "../src/features/catalog/CatalogEntry.js";
import {
  entryFrom,
  processFiltersFromHash,
} from "../src/features/catalog/process-navigation.js";

const api = {
  organizationId: "00000000-0000-4000-8000-000000000001",
} as unknown as ApiClient;
const catalogId = "00000000-0000-4000-8000-0000000000c1";
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const process = (
  n: number,
  name: string,
  parentId: string | null,
  hasDiagram: boolean,
) => ({
  id: id(n),
  name,
  description: "",
  categoryId: null,
  catalogId,
  ownerId: id(99),
  status: "active" as const,
  version: 1,
  updatedAt: "2026-12-05T00:00:00.000Z",
  favorite: false,
  parentId,
  childrenTitle: null,
  position: 0,
  hasDiagram,
});
const catalog = {
  id: catalogId,
  version: 1,
  name: "Processus",
  description: "",
  icon: "Layers",
  libraryKeys: ["bpmn"],
  levelLabels: ["Macro-processus", "Processus"],
  childrenTitle: null,
  showNumbering: false,
  inventoryIds: [],
  inventoryScopes: [],
  ownerId: id(99),
  processCount: 3,
  permission: "edit",
} as unknown as CatalogDetail["catalog"];
const detail: CatalogDetail = {
  catalog,
  categories: [],
  processes: [
    process(1, "Piloter", null, false),
    process(2, "Planifier", id(1), true),
    process(3, "Vide", null, false),
    process(4, "Livrer", null, true),
  ],
  numbers: {},
  permissions: [],
  categoryPermissions: [],
};

const shelves = (permissions: string[] = ["process.edit"]) =>
  renderToStaticMarkup(
    <AccessContext.Provider value={{ administrator: false, permissions }}>
      <CatalogShelves
        heading={null}
        detail={detail}
        tree={buildTree(detail)}
        returnTo={`#processes?catalogId=${catalogId}`}
        onOpen={() => {}}
        onSeeAll={() => {}}
      />
    </AccessContext.Provider>,
  );

describe("catalogue entries without a diagram", () => {
  it("creates a diagram by default, an entry only when asked", () => {
    const base = { name: "Piloter", description: "" };
    expect(processCreationInputSchema.parse(base).diagram).toBe(true);
    expect(
      processCreationInputSchema.parse({ ...base, diagram: false }).diagram,
    ).toBe(false);
  });

  it("shows no Ouvrir on an entry without a diagram", () => {
    const html = shelves();
    expect(html).toContain("Piloter");
    expect(html).toContain("Vide");
    expect(html).toContain('aria-label="Ouvrir le schéma Livrer"');
    expect(html).not.toContain('aria-label="Ouvrir le schéma Piloter"');
    expect(html).not.toContain('aria-label="Ouvrir le schéma Vide"');
    expect(html).toContain('aria-label="Fiche de Vide"');
    expect(html).not.toContain("Créer le schéma");
  });

  it("shows Fiche on a Classement card only to people who may edit it", () => {
    expect(shelves([])).not.toContain('aria-label="Fiche de Vide"');
  });

  it("offers Classement next to the new diagram", () => {
    const html = renderToStaticMarkup(
      <AccessContext.Provider value={{ administrator: false, permissions: [] }}>
        <DiagramCreation
          api={api}
          catalogs={[catalog]}
          initialCatalogId={catalogId}
          onCancel={() => {}}
          onSaved={() => {}}
          onCreatedEntry={() => {}}
        />
      </AccessContext.Provider>,
    );
    expect(html).toContain("Nouveau schéma");
    expect(html).toContain("Classement");
    // Without catalog.import, no import choice.
    expect(html).not.toContain("Importer un schéma");
  });

  const context = (editable: boolean, hasDiagram = false): ProcessContext =>
    ({
      process: process(1, "Piloter", null, hasDiagram),
      catalog,
      editable,
      manageable: editable,
      deletable: false,
      paletteLibraryIds: [],
    }) as unknown as ProcessContext;
  const record = (editable: boolean, permissions: string[] = []) =>
    renderToStaticMarkup(
      <AccessContext.Provider value={{ administrator: false, permissions }}>
        <EntryRecord
          api={api}
          returnTo={`#processes?catalogId=${catalogId}`}
          data={{ context: context(editable), detail }}
          onChanged={() => {}}
        />
      </AccessContext.Provider>,
    );

  it("creates the diagram from the record of an editor only", () => {
    const html = record(true, ["catalog.import"]);
    expect(html).toContain("Créer le schéma");
    expect(html).toContain("Nouveau");
    expect(html).toContain("Importer");
    expect(html).toContain("Planifier");
    expect(record(true)).not.toContain("Importer");
    const reader = record(false);
    expect(reader).toContain("Piloter");
    expect(reader).not.toContain("Créer le schéma");
  });

  it("returns from the record to the list it came from", () => {
    const hash = entryFrom(`#processes?catalogId=${catalogId}`, id(1));
    expect(hash).toBe(`#processes?catalogId=${catalogId}&entry=${id(1)}`);
    expect(processFiltersFromHash(hash)?.entry).toBe(id(1));
    expect(
      processFiltersFromHash(`#processes?entry=not-an-id`)?.entry,
    ).toBeUndefined();
  });
});
