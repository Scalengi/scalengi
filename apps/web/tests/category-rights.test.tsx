// ADR 0041: rights on one category of a catalogue, for a person or a
// function, on top of the catalogue rights.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CatalogDetail } from "@scalengi/contracts";
import {
  catalogDetailSchema,
  categoryPermissionInputSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../src/shared/api.js";
import { AccessContext } from "../src/shared/access.js";
import { mayCreateIn, mayCreateSome } from "../src/shared/catalog-rights.js";
import { ProcessCreationForm } from "../src/features/catalog/ProcessForm.js";
import { CatalogSettings } from "../src/features/catalog/CatalogSettings.js";
import { CategoryAccess } from "../src/features/catalog/CategoryAccess.js";

const api = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  request: () => new Promise(() => {}),
} as unknown as ApiClient;
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const category = (n: number, name: string) => ({
  id: id(n),
  name,
  description: "",
  position: n,
  processCount: 0,
});
const detail = (
  permission: "view" | "create_process" | "manage",
  creatableCategoryIds: string[] = [],
): CatalogDetail =>
  catalogDetailSchema.parse({
    catalog: {
      id: id(1),
      version: 1,
      name: "Processus",
      description: "",
      icon: "Layers",
      libraryKeys: ["bpmn"],
      levelLabels: [],
      childrenTitle: null,
      showNumbering: false,
      inventoryIds: null,
      inventoryScopes: null,
      ownerId: id(99),
      permission,
      processCount: 0,
      creatableCategoryIds,
    },
    categories: [category(10, "Pilotage"), category(11, "Support")],
    processes: [],
    permissions: [],
    categoryPermissions: [
      {
        id: id(20),
        categoryId: id(10),
        userId: null,
        roleId: id(30),
        permission: "edit",
        label: "Qualité",
      },
    ],
  });

describe("category rights", () => {
  it("accepts a person or a function, view or edit", () => {
    const base = { categoryId: id(10), permission: "view" };
    expect(
      categoryPermissionInputSchema.safeParse({ ...base, userId: id(2) })
        .success,
    ).toBe(true);
    expect(categoryPermissionInputSchema.safeParse(base).success).toBe(false);
    expect(
      categoryPermissionInputSchema.safeParse({
        ...base,
        userId: id(2),
        roleId: id(3),
      }).success,
    ).toBe(false);
    expect(
      categoryPermissionInputSchema.safeParse({
        ...base,
        userId: id(2),
        permission: "manage",
      }).success,
    ).toBe(false);
  });

  it("adds the edited categories to the catalogue right", () => {
    const reader = detail("view").catalog;
    const editor = detail("view", [id(10)]).catalog;
    const creator = detail("create_process").catalog;
    expect(mayCreateSome(reader)).toBe(false);
    expect(mayCreateSome(editor)).toBe(true);
    expect(mayCreateIn(editor, id(10))).toBe(true);
    expect(mayCreateIn(editor, id(11))).toBe(false);
    expect(mayCreateIn(editor, null)).toBe(false);
    expect(mayCreateIn(creator, null)).toBe(true);
    expect(mayCreateIn(creator, id(11))).toBe(true);
  });

  it("offers only the edited categories through a category right", () => {
    const form = (d: CatalogDetail) =>
      renderToStaticMarkup(
        <ProcessCreationForm api={api} detail={d} onSaved={() => {}} />,
      );
    const restricted = form(detail("view", [id(10)]));
    expect(restricted).toContain("Pilotage");
    expect(restricted).not.toContain("Support");
    expect(restricted).not.toContain("Sans catégorie");
    const full = form(detail("create_process"));
    expect(full).toContain("Support");
    expect(full).toContain("Sans catégorie");
  });

  it("gives each category an access button in the settings", () => {
    const html = renderToStaticMarkup(
      <AccessContext.Provider value={{ administrator: false, permissions: [] }}>
        <CatalogSettings
          api={api}
          detail={detail("manage")}
          tab="categories"
          onSaved={() => {}}
        />
      </AccessContext.Provider>,
    );
    expect(html).toContain('aria-label="Accès à Pilotage"');
    expect(html).toContain('aria-label="Accès à Support"');
  });

  it("lists the rights of one category, view or edit", () => {
    const d = detail("manage");
    const access = (n: number) =>
      renderToStaticMarkup(
        <CategoryAccess
          api={api}
          detail={d}
          category={d.categories[n]!}
          directory={{
            members: [{ id: id(2), name: "Alice" }],
            roles: [{ id: id(30), name: "Qualité" }],
          }}
          onRevoke={() => {}}
          onClose={() => {}}
          onSaved={() => {}}
        />,
      );
    const pilotage = access(0);
    expect(pilotage).toContain("Accès à Pilotage");
    expect(pilotage).toContain("Fonction · Modifier");
    expect(pilotage).toContain("Voir");
    expect(access(1)).not.toContain("Fonction · Modifier");
  });
});
