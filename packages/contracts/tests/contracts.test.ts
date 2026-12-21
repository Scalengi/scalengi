import { describe, expect, it } from "vitest";
import {
  moduleManifestSchema,
  platformStatusSchema,
  modelingSnapshotSchema,
} from "../src/public.js";
describe("module contract", () => {
  it("accepts only reviewed Modeling document producers, including existing alpha.2 documents", () => {
    const snapshot = {
      revision: 1,
      document: {},
      editable: false,
      libraries: [],
    };
    for (const packageVersion of [
      "0.1.0-alpha.2",
      "0.1.0-alpha.3",
      "0.1.0-alpha.4",
      "0.1.0-alpha.5",
      "0.1.0-alpha.6",
      "0.1.0-alpha.7",
      "0.1.0-alpha.8",
      "0.1.0-alpha.10",
      "0.1.0-alpha.11",
      "0.1.0-alpha.12",
      "0.1.0-alpha.13",
      "0.1.0-alpha.14",
      "0.1.0-alpha.15",
      "0.1.0-alpha.16",
      "0.1.0-alpha.17",
      "0.1.0-alpha.18",
      "0.1.0-alpha.19",
      "0.1.0-alpha.20",
      "0.1.0-alpha.21",
      "0.1.0-alpha.22",
      "0.1.0-alpha.23",
      "0.1.0-alpha.24",
      "0.1.0-alpha.25",
      "0.1.0-alpha.26",
      "0.1.0-alpha.27",
      "0.1.0-alpha.28",
      "1.0.0",
    ])
      expect(
        modelingSnapshotSchema.safeParse({ ...snapshot, packageVersion })
          .success,
      ).toBe(true);
    for (const packageVersion of [
      "0.1.0-alpha.9",
      "0.1.0-alpha.29",
      "0.1.0",
      "unknown",
    ])
      expect(
        modelingSnapshotSchema.safeParse({ ...snapshot, packageVersion })
          .success,
      ).toBe(false);
  });
  it("rejects incompatible API and unexpected executable metadata", () => {
    expect(
      moduleManifestSchema.safeParse({
        id: "test.module",
        title: "Test",
        version: "1.0.0",
        coreApiVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      moduleManifestSchema.safeParse({
        id: "test.module",
        title: "Test",
        version: "1.0.0",
        coreApiVersion: 1,
        url: "https://example.invalid/module.js",
      }).success,
    ).toBe(false);
  });
  it("rejects malformed identifiers and missing versions", () => {
    expect(
      moduleManifestSchema.safeParse({
        id: "../module",
        title: "Test",
        coreApiVersion: 1,
      }).success,
    ).toBe(false);
  });
  it("rejects malformed platform responses", () => {
    expect(
      platformStatusSchema.safeParse({
        name: "Scalengi",
        coreApiVersion: 1,
        modules: null,
      }).success,
    ).toBe(false);
  });
});

it("validates catalog permissions, original library identifiers and concurrent update versions", async () => {
  const {
    permissionInputSchema,
    catalogInputSchema,
    catalogUpdateSchema,
    identitySessionSchema,
  } = await import("../src/public.js");
  expect(
    permissionInputSchema.safeParse({ permission: "manage" }).success,
  ).toBe(false);
  expect(
    permissionInputSchema.safeParse({
      userId: "11111111-1111-4111-8111-111111111111",
      roleId: "22222222-2222-4222-8222-222222222222",
      permission: "manage",
    }).success,
  ).toBe(false);
  expect(
    catalogInputSchema.parse({
      name: "Préparation",
      libraryKeys: ["display", "code-architecture", "frontend-structure"],
    }).libraryKeys,
  ).toHaveLength(3);
  expect(
    catalogInputSchema.safeParse({
      name: "Doublon",
      libraryKeys: ["diagram", "diagram"],
    }).success,
  ).toBe(false);
  expect(catalogUpdateSchema.safeParse({ name: "Sans version" }).success).toBe(
    false,
  );
  expect(
    identitySessionSchema.parse({
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "member@scalengi.invalid",
        displayName: "Membre",
        isActive: true,
        role: "admin",
      },
      csrfToken: "a".repeat(32),
      installationProfile: "standard",
    }).user,
  ).not.toHaveProperty("role");
});

it("keeps existing appearance preferences compatible while rejecting unknown colors", async () => {
  const { preferencesSchema } = await import("../src/public.js");
  expect(
    preferencesSchema.parse({ theme: "light", density: "comfortable" }),
  ).toEqual({
    theme: "light",
    density: "comfortable",
    themeColor: "blue",
    showMinimap: false,
    alignmentGuides: true,
    favoriteShapeIds: [],
    motion: "full",
    locale: "organization",
    catalogView: "cards",
  });
  expect(
    preferencesSchema.safeParse({
      favoriteShapeIds: Array.from({ length: 201 }, (_, i) => `s:${i}`),
    }).success,
  ).toBe(false);
  expect(
    preferencesSchema.safeParse({ themeColor: "custom-executable" }).success,
  ).toBe(false);
  expect(preferencesSchema.safeParse({ locale: "de" }).success).toBe(true);
  expect(preferencesSchema.safeParse({ locale: "it" }).success).toBe(false);
});

it("offers organization languages with a default among them", async () => {
  const { languageSettingsSchema, organizationSchema } =
    await import("../src/public.js");
  expect(
    languageSettingsSchema.safeParse({ available: ["en", "es"], default: "en" })
      .success,
  ).toBe(true);
  for (const value of [
    { available: [], default: "fr" },
    { available: ["fr"], default: "en" },
    { available: ["fr", "fr"], default: "fr" },
    { available: ["fr", "xx"], default: "fr" },
  ])
    expect(languageSettingsSchema.safeParse(value).success).toBe(false);
  // Older servers without the field still parse, with the languages of that time.
  expect(
    organizationSchema.parse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "Ancienne",
      role: "member",
    }).languages,
  ).toEqual({ available: ["fr", "en", "es"], default: "fr" });
});

it("requires a metadata version for updates without adding it to creations", async () => {
  const { processInputSchema, processUpdateSchema } =
    await import("../src/public.js");
  expect(processInputSchema.safeParse({ name: "Création" }).success).toBe(true);
  expect(
    processInputSchema.safeParse({ name: "Création", version: 1 }).success,
  ).toBe(false);
  for (const version of [undefined, 0, -1, 1.5, 2147483647])
    expect(
      processUpdateSchema.safeParse({ name: "Modification", version }).success,
    ).toBe(false);
  expect(
    processUpdateSchema.parse({ name: "Modification", version: 2 }).version,
  ).toBe(2);
});

it("bounds business references to native IDs and requires a complete restoration intent without permission fields", async () => {
  const { processLinksInputSchema, processVersionRestoreInputSchema } =
    await import("../src/public.js");
  const id = "11111111-1111-4111-8111-111111111111";
  expect(
    processLinksInputSchema.safeParse({
      revision: 0,
      links: [{ targetType: "url", targetId: "javascript:alert(1)" }],
    }).success,
  ).toBe(false);
  expect(
    processLinksInputSchema.safeParse({
      revision: 0,
      links: Array.from({ length: 33 }, () => ({
        targetType: "process",
        targetId: id,
      })),
    }).success,
  ).toBe(false);
  for (const [url, valid] of [
    ["https://example.org/a", true],
    ["http://intranet/a", true],
    ["javascript:alert(1)", false],
    ["data:text/html,x", false],
  ] as const)
    expect(
      processLinksInputSchema.safeParse({
        revision: 0,
        links: [{ targetType: "external", targetId: id, label: "Guide", url }],
      }).success,
    ).toBe(valid);
  const restore = {
    requestId: id,
    sessionId: id,
    documentRevision: 0,
    processVersion: 1,
    responsibilityRevision: 0,
    linkRevision: 0,
    reason: "Restauration",
  };
  expect(processVersionRestoreInputSchema.safeParse(restore).success).toBe(
    true,
  );
  for (const key of [
    "requestId",
    "sessionId",
    "documentRevision",
    "processVersion",
    "responsibilityRevision",
    "linkRevision",
  ]) {
    const incomplete: Record<string, unknown> = { ...restore };
    delete incomplete[key];
    expect(processVersionRestoreInputSchema.safeParse(incomplete).success).toBe(
      false,
    );
  }
  expect(
    processVersionRestoreInputSchema.safeParse({ ...restore, reason: "   " })
      .success,
  ).toBe(false);
  expect(
    processVersionRestoreInputSchema.safeParse({ ...restore, ownerId: id })
      .success,
  ).toBe(false);
});

it("validates the personal minimap preference without accepting a target account", async () => {
  const { preferencesSchema } = await import("../src/public.js");
  expect(preferencesSchema.parse({ showMinimap: true }).showMinimap).toBe(true);
  for (const showMinimap of ["true", 1, null])
    expect(preferencesSchema.safeParse({ showMinimap }).success).toBe(false);
  expect(
    preferencesSchema.safeParse({
      showMinimap: true,
      userId: "another-account",
    }).success,
  ).toBe(false);
});

it("keeps members readable from older servers and closes permission keys", async () => {
  const { memberSchema, permissionKeySchema, corePermissions } =
    await import("../src/public.js");
  expect(
    memberSchema.parse({
      id: "00000000-0000-4000-8000-000000000001",
      email: "ancien@scalengi.invalid",
      name: "Ancien",
      role: "member",
      roleIds: [],
    }).accessRoleId,
  ).toBeNull();
  for (const key of [...corePermissions, "data.keys"])
    expect(permissionKeySchema.safeParse(key).success).toBe(true);
  for (const key of ["process", "Process.read", "process.read;drop", "*"])
    expect(permissionKeySchema.safeParse(key).success).toBe(false);
});
