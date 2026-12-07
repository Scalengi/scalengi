// Users created from the Users page, and their business functions chosen in
// a multiple choice that follows the hierarchy.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BusinessRole } from "@scalengi/contracts";
import {
  functionRows,
  functionTree,
  initialExpansion,
} from "../src/features/settings/function-tree.js";
import { FunctionTreePicker } from "../src/features/settings/FunctionTreePicker.js";
import {
  defaultName,
  generatedPassword,
} from "../src/features/settings/MembersSettings.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const role = (n: number, name: string, parent?: number): BusinessRole => ({
  id: id(n),
  name,
  parentId: parent ? id(parent) : null,
});
// Direction > (Finance > Comptabilité, Achats), Qualité; Orpheline has an unknown parent.
const roles = [
  role(5, "Qualité"),
  role(3, "Comptabilité", 2),
  role(2, "Finance", 1),
  role(1, "Direction"),
  role(4, "Achats", 1),
  { ...role(6, "Orpheline"), parentId: id(99) },
];
const names = (rows: ReturnType<typeof functionRows>) =>
  rows.map((row) => `${"·".repeat(row.depth)}${row.role.name}`);

describe("business function hierarchy", () => {
  const tree = functionTree(roles);
  it("nests each function under its parent, sorted by name", () => {
    const all = new Set(roles.map((r) => r.id));
    expect(names(functionRows(tree, all))).toEqual([
      "Direction",
      "·Achats",
      "·Finance",
      "··Comptabilité",
      "Orpheline",
      "Qualité",
    ]);
  });

  it("shows children only once their parent is unfolded", () => {
    expect(names(functionRows(tree, new Set()))).toEqual([
      "Direction",
      "Orpheline",
      "Qualité",
    ]);
    expect(names(functionRows(tree, new Set([id(1)])))).toEqual([
      "Direction",
      "·Achats",
      "·Finance",
      "Orpheline",
      "Qualité",
    ]);
  });

  it("keeps the ancestors of each match while searching, accents ignored", () => {
    expect(names(functionRows(tree, new Set(), "comptabilite"))).toEqual([
      "Direction",
      "·Finance",
      "··Comptabilité",
    ]);
    expect(functionRows(tree, new Set(), "zzz")).toEqual([]);
  });

  it("never loops on a cycle and lists each function once", () => {
    const cyclic = [
      { ...role(1, "A"), parentId: id(2) },
      { ...role(2, "B"), parentId: id(1) },
    ];
    const rows = functionRows(functionTree(cyclic), new Set([id(1), id(2)]));
    expect(rows.map((r) => r.role.name).sort()).toEqual(["A", "B"]);
  });

  it("unfolds a short list, and only the path to the choices of a long one", () => {
    expect(initialExpansion(roles, [])).toEqual(
      new Set([id(1), id(2), id(99)]),
    );
    expect(initialExpansion(roles, [id(3)], 2)).toEqual(
      new Set([id(2), id(1)]),
    );
  });
});

describe("function picker", () => {
  const render = (selected: string[]) =>
    renderToStaticMarkup(
      <FunctionTreePicker
        roles={roles}
        selected={selected}
        onChange={() => {}}
        label="Fonctions de Camille"
        name="roles"
      />,
    );
  it("shows the chosen functions as removable chips and checks only them", () => {
    const html = render([id(2)]);
    expect(html).toContain('aria-label="Retirer la fonction Finance"');
    expect(html).toContain('type="hidden" name="roles" value="' + id(2));
    // Finance is checked; its child Comptabilité is not chosen implicitly.
    const checked = html.match(/checked=""/g) ?? [];
    expect(checked).toHaveLength(1);
    expect(html).not.toContain("Retirer la fonction Comptabilité");
  });

  it("indents children and offers to fold their parents", () => {
    const html = render([]);
    expect(html).toContain('aria-label="Replier Direction"');
    expect(html).toContain('data-depth="2"');
    expect(html).toContain("padding-inline-start:36px");
    expect(html).toContain("Aucune fonction");
  });

  it("explains an organization without functions", () => {
    const html = renderToStaticMarkup(
      <FunctionTreePicker
        roles={[]}
        selected={[]}
        onChange={() => {}}
        label="Fonctions"
      />,
    );
    expect(html).toContain("Aucune fonction métier n’est encore définie.");
  });
});

describe("account creation helpers", () => {
  it("names an account from its address when no name is typed", () => {
    expect(defaultName("jean-marc.dupont@exemple.fr")).toBe("Jean Marc Dupont");
    expect(defaultName("x@exemple.fr")).toBe("x@exemple.fr");
  });

  it("generates passwords the identity policy accepts", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const value = generatedPassword();
      expect(value).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
      expect(value).toMatch(/[A-Z]/);
      expect(value).toMatch(/[a-z]/);
      expect(value).toMatch(/\d/);
      seen.add(value);
    }
    expect(seen.size).toBe(100);
  });
});
