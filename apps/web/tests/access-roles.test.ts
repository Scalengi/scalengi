import { describe, expect, it } from "vitest";
import { corePermissions, supportedLocales } from "@scalengi/contracts";
import {
  loadCatalog,
  sourceCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../src/shared/i18n/catalog.js";
import {
  familyLevels,
  levelOf,
  permissionFamilies,
  samePermissions,
} from "../src/features/settings/access-roles.js";

const t = (key: MessageKey, params?: MessageParams) =>
  translate(sourceCatalog, key, params);
const telemetry = {
  label: "Telemetry",
  items: [
    {
      key: "data.read",
      label: { fr: "Consulter les variables", en: "View variables" },
    },
  ],
};

const shown = corePermissions;

describe("access role matrix", () => {
  it("groups Core permissions into the families of ADR 0032", () => {
    const families = permissionFamilies(corePermissions, t, []);
    expect(families.map((family) => family.label)).toEqual([
      "Schémas",
      "Catalogues",
      "Référentiel",
      "Administration",
      "Mises à jour",
    ]);
    expect(families.flatMap((f) => f.rows.map((r) => r.key))).toEqual(shown);
    const administration = families.at(-2);
    // Finer administration permissions, tool settings first.
    expect(administration?.rows.map((row) => row.key)).toEqual([
      "org.settings",
      "metamodel.manage",
      "odata.manage",
      "members.manage",
      "roles.manage",
      "functions.manage",
      "audit.read",
      "auth.manage",
    ]);
  });

  it("labels every Core permission in every language", async () => {
    for (const locale of supportedLocales) {
      const catalog = await loadCatalog(locale);
      for (const key of shown) {
        const label = translate(catalog, `permissions.${key}.label`);
        expect(label, `${locale} ${key}`).not.toBe(`permissions.${key}.label`);
        expect(label.length, `${locale} ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it("uses extension labels and keeps unlabeled keys visible", () => {
    const families = permissionFamilies(
      ["process.read", "data.read", "data.manage", "geo.read"],
      t,
      [telemetry],
    );
    expect(families.map((family) => family.label)).toEqual([
      "Schémas",
      "Module Telemetry",
      "Module data",
      "Module geo",
    ]);
    expect(families[1]?.rows).toEqual([
      { key: "data.read", label: "Consulter les variables", hint: "" },
    ]);
    expect(families[2]?.rows[0]?.label).toBe("data.manage");
    expect(
      permissionFamilies(["data.read"], t, [telemetry], "en")[0]?.rows[0]
        ?.label,
    ).toBe("View variables");
  });

  it("compares permission sets regardless of order", () => {
    expect(samePermissions(["a.b", "c.d"], ["c.d", "a.b"])).toBe(true);
    expect(samePermissions(["a.b"], ["a.b", "c.d"])).toBe(false);
    expect(samePermissions(["a.b", "a.b"], ["a.b"])).toBe(true);
  });

  it("offers linked objects without the Inventories area", () => {
    const families = permissionFamilies(corePermissions, t, []);
    const inventory = families.find((family) => family.id === "inventory")!;
    const levels = familyLevels(inventory);
    expect(levels.map((level) => level.level)).toEqual([
      "none",
      "linked",
      "read",
      "edit",
      "manage",
    ]);
    expect(levelOf(levels, inventory, ["inventory.read"])).toBe("linked");
    expect(
      levelOf(levels, inventory, ["inventory.read", "inventory.browse"]),
    ).toBe("read");
  });

  it("offers cumulative levels per family and reads a role's level", () => {
    const families = permissionFamilies(
      [...corePermissions, "data.read", "data.manage"],
      t,
      [
        {
          ...telemetry,
          items: [
            ...telemetry.items,
            { key: "data.manage", label: { fr: "Gérer", en: "Manage" } },
          ],
        },
      ],
    );
    const levels = (id: string) => {
      const family = families.find((f) => f.id === id)!;
      return { family, levels: familyLevels(family) };
    };
    const process = levels("process");
    expect(process.levels.map((l) => l.level)).toEqual([
      "none",
      "read",
      "edit",
      "manage",
    ]);
    expect(process.levels[1]!.keys).toEqual([
      "process.read",
      "process.export",
      "process.comment",
    ]);
    expect(levelOf(process.levels, process.family, [])).toBe("none");
    expect(
      levelOf(process.levels, process.family, [
        "process.comment",
        "process.read",
        "process.export",
        "inventory.read",
      ]),
    ).toBe("read");
    expect(
      levelOf(process.levels, process.family, ["process.read", "process.edit"]),
    ).toBe("custom");
    // The default roles (migrations 026, 049 and 050) always read as a level, never as custom.
    const member = [
      "process.read",
      "process.edit",
      "process.export",
      "process.share",
      "process.versions",
      "process.comment",
      "catalog.create_process",
      "catalog.import",
      "catalog.configure",
      "inventory.read",
      "inventory.browse",
      "data.read",
    ];
    const viewer = [
      "process.read",
      "process.export",
      "process.comment",
      "inventory.read",
      "inventory.browse",
      "data.read",
    ];
    for (const family of families)
      for (const granted of [
        member,
        viewer,
        [...corePermissions, "data.read", "data.manage"],
      ])
        expect(levelOf(familyLevels(family), family, granted)).not.toBe(
          "custom",
        );
    expect(levels("catalog").levels.map((l) => l.level)).toEqual([
      "none",
      "edit",
      "manage",
    ]);
    // Audit trail, then tool settings, then all of administration.
    const administration = levels("administration");
    expect(administration.levels.map((l) => l.level)).toEqual([
      "none",
      "read",
      "edit",
      "manage",
    ]);
    expect(administration.levels[1]!.keys).toEqual(["audit.read"]);
    expect(
      levelOf(administration.levels, administration.family, [
        "org.settings",
        "metamodel.manage",
        "odata.manage",
        "audit.read",
      ]),
    ).toBe("edit");
    expect(
      levelOf(administration.levels, administration.family, ["members.manage"]),
    ).toBe("custom");
    expect(administration.levels.at(-1)!.keys).toHaveLength(8);
    // Updates have a single read level, off for the default roles.
    const updates = levels("updates");
    expect(updates.levels.map((l) => l.level)).toEqual(["none", "read"]);
    expect(levelOf(updates.levels, updates.family, member)).toBe("none");
    expect(
      levelOf(updates.levels, updates.family, [...member, "updates.read"]),
    ).toBe("read");
    // An extension: read keeps its `.read` permissions, manage grants them all.
    const extension = families.find((f) => f.id.startsWith("extension:"))!;
    expect(familyLevels(extension).map((l) => l.level)).toEqual([
      "none",
      "read",
      "manage",
    ]);
  });
});
