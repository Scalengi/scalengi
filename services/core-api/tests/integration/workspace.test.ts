import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "member", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const revoked = new Set<string>();
const owner = users[0]!,
  member = users[1]!,
  outsider = users[2]!;
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value || revoked.has(value.user.id))
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org?: string,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
let organization: string,
  foreign: string,
  catalog: string,
  category: string,
  processId: string,
  role: string;
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  organization = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Atelier intégration",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Organisation étrangère",
    })
  ).json().id;
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "audit_events",
    "favorites",
    "processes",
    "catalog_permissions",
    "categories",
    "catalogs",
    "role_members",
    "business_roles",
    "memberships",
    "organizations",
  ]) {
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = ANY($1::uuid[])`,
      [[organization, foreign].filter(Boolean)],
    );
  }
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});
it("requires authentication, Origin and CSRF; no registration/admin proxy", async () => {
  expect((await app.inject("/api/v1/workspace")).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        url: "/api/v1/organizations",
        method: "POST",
        payload: { name: "forged", version: 1 },
        headers: { cookie: `scalengi_session=${owner.user.id}` },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        url: "/api/auth/register",
        method: "POST",
        payload: {},
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (await app.inject({ url: "/api/admin/users", method: "POST", payload: {} }))
      .statusCode,
  ).toBe(404);
});
it("creates and persists catalogs; rejects duplicates and tenant overrides", async () => {
  const response = await request(
    owner,
    "/catalogs",
    "POST",
    {
      name: "Opérations",
      description: "Processus internes",
      icon: "layers",
      libraryKeys: ["bpmn"],
    },
    organization,
  );
  expect(response.statusCode).toBe(200);
  catalog = response.json().id;
  expect(
    (
      await request(
        owner,
        "/catalogs",
        "POST",
        { name: "opérations" },
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        outsider,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await request(outsider, `/catalogs/${catalog}`, "GET", undefined, foreign))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        owner,
        "/catalogs",
        "POST",
        { name: "injection", orgId: foreign },
        organization,
      )
    ).statusCode,
  ).toBe(400);
  const second = createDatabase(url!);
  try {
    const result = await second.transaction(
      owner.user.id,
      organization,
      (sql) =>
        sql.query("SELECT name FROM catalogs WHERE org_id=$1 AND id=$2", [
          organization,
          catalog,
        ]),
    );
    expect(result.rows[0].name).toBe("Opérations");
  } finally {
    await second.close();
  }
});
it("keeps functions distinct from security roles, prevents cycles and foreign parents", async () => {
  role = (
    await request(owner, "/roles", "POST", { name: "Qualité" }, organization)
  ).json().id;
  const child = (
    await request(
      owner,
      "/roles",
      "POST",
      { name: "Auditeurs", parentId: role },
      organization,
    )
  ).json().id;
  expect(
    (
      await request(
        owner,
        `/roles/${role}`,
        "PUT",
        { name: "Qualité", parentId: child },
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        owner,
        "/roles",
        "POST",
        { name: "Intrus", parentId: randomUUID() },
        organization,
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (await request(owner, `/roles/${role}`, "DELETE", undefined, organization))
      .statusCode,
  ).toBe(409);
  expect(
    (await request(owner, `/roles/${child}`, "DELETE", undefined, organization))
      .statusCode,
  ).toBe(200);
});
it("grants catalog rights by function and revokes them immediately", async () => {
  expect(
    (
      await request(
        owner,
        "/members",
        "POST",
        { email: member.user.email, role: "member", roleIds: [role] },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(member, "/catalogs", "GET", undefined, organization)).json(),
  ).toEqual({ catalogs: [] });
  expect(
    (
      await request(
        member,
        "/catalogs",
        "POST",
        { name: "Escalade" },
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/permissions`,
        "POST",
        { roleId: role, permission: "view" },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}`,
        "PUT",
        { name: "forged", version: 1 },
        organization,
      )
    ).statusCode,
  ).toBe(403);
  const permission = (
    await request(owner, `/catalogs/${catalog}`, "GET", undefined, organization)
  ).json().permissions[0].id;
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/permissions/${permission}`,
        "DELETE",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(403);
});
it("creates categories/process metadata, favorites and accurate overview; prevents nonempty deletion", async () => {
  category = (
    await request(
      owner,
      `/catalogs/${catalog}/categories`,
      "POST",
      { name: "Production" },
      organization,
    )
  ).json().id;
  processId = (
    await request(
      owner,
      `/catalogs/${catalog}/processes`,
      "POST",
      { name: "Contrôle", categoryId: category, status: "review" },
      organization,
    )
  ).json().id;
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/processes/${processId}/favorite`,
        "PUT",
        { enabled: true },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  const overview = (
    await request(owner, "/overview", "GET", undefined, organization)
  ).json();
  expect(overview).toMatchObject({
    catalogCount: 1,
    processCount: 1,
    draftCount: 0,
    reviewCount: 1,
    activeCount: 0,
    archivedCount: 0,
    modifiedCount: 1,
    ownedCount: 1,
    favoriteCount: 1,
  });
  expect(overview.favorites[0].id).toBe(processId);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/categories/${category}`,
        "DELETE",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}`,
        "DELETE",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/processes`,
        "POST",
        { name: "foreign", categoryId: randomUUID() },
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(outsider, "/overview", "GET", undefined, foreign)).json()
      .processCount,
  ).toBe(0);
});
it("protects the last owner, member administration and foreign subjects", async () => {
  expect(
    (
      await request(
        owner,
        `/members/${owner.user.id}`,
        "PUT",
        { role: "member", roleIds: [] },
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(member, "/members", "GET", undefined, organization))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        member,
        `/members/${member.user.id}`,
        "PUT",
        { role: "owner", roleIds: [] },
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/permissions`,
        "POST",
        { userId: outsider.user.id, permission: "manage" },
        organization,
      )
    ).statusCode,
  ).toBe(409);
});
it("keeps minimap personal, validates inputs and preserves it for older clients", async () => {
  expect(
    (await request(owner, "/preferences", "PUT", { showMinimap: true }))
      .statusCode,
  ).toBe(200);
  expect(
    (await request(owner, "/workspace")).json().preferences.showMinimap,
  ).toBe(true);
  expect(
    (await request(member, "/workspace")).json().preferences.showMinimap,
  ).toBe(false);
  expect(
    (
      await request(owner, "/preferences", "PUT", {
        theme: "light",
        density: "compact",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, "/workspace")).json().preferences.showMinimap,
  ).toBe(true);
  for (const body of [
    { showMinimap: "yes" },
    { showMinimap: false, userId: member.user.id },
  ])
    expect((await request(owner, "/preferences", "PUT", body)).statusCode).toBe(
      400,
    );
  expect(
    (await request(owner, "/workspace")).json().preferences.showMinimap,
  ).toBe(true);
  expect(
    (await request(owner, "/preferences", "PUT", { showMinimap: false }))
      .statusCode,
  ).toBe(200);
});

it("keeps motion personal, preserves older clients and rejects invalid preferences", async () => {
  expect((await request(owner, "/workspace")).json().preferences.motion).toBe(
    "full",
  );
  expect(
    (await request(owner, "/preferences", "PUT", { motion: "reduced" }))
      .statusCode,
  ).toBe(200);
  expect((await request(owner, "/workspace")).json().preferences.motion).toBe(
    "reduced",
  );
  expect((await request(member, "/workspace")).json().preferences.motion).toBe(
    "full",
  );
  await request(owner, "/preferences", "PUT", { showMinimap: false });
  expect((await request(owner, "/workspace")).json().preferences.motion).toBe(
    "reduced",
  );
  for (const body of [
    { motion: "fast" },
    { motion: false },
    { motion: "full", userId: member.user.id },
  ])
    expect((await request(owner, "/preferences", "PUT", body)).statusCode).toBe(
      400,
    );
  expect(
    (await request(owner, "/preferences", "PUT", { motion: "system" }))
      .statusCode,
  ).toBe(200);
  expect((await request(owner, "/workspace")).json().preferences.motion).toBe(
    "system",
  );
  await request(owner, "/preferences", "PUT", { motion: "full" });
});

it("keeps palette favourites and alignment guides per person, preserved for older clients", async () => {
  const prefs = async (user: typeof owner) =>
    (await request(user, "/workspace")).json().preferences;
  expect(await prefs(owner)).toMatchObject({
    alignmentGuides: true,
    favoriteShapeIds: [],
  });
  expect(
    (
      await request(owner, "/preferences", "PUT", {
        favoriteShapeIds: ["bpmn:task", "uml:class", "grafcet:step"],
        alignmentGuides: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(await prefs(owner)).toMatchObject({
    alignmentGuides: false,
    favoriteShapeIds: ["bpmn:task", "uml:class", "grafcet:step"],
  });
  expect((await prefs(member)).favoriteShapeIds).toEqual([]);
  // A client that omits them (the profile form, an older version) keeps them.
  await request(owner, "/preferences", "PUT", { showMinimap: true });
  expect(await prefs(owner)).toMatchObject({
    alignmentGuides: false,
    favoriteShapeIds: ["bpmn:task", "uml:class", "grafcet:step"],
  });
  for (const body of [
    { favoriteShapeIds: "bpmn:task" },
    { favoriteShapeIds: [""] },
    { favoriteShapeIds: Array.from({ length: 201 }, (_, i) => `s:${i}`) },
    { alignmentGuides: "yes" },
  ])
    expect((await request(owner, "/preferences", "PUT", body)).statusCode).toBe(
      400,
    );
  await request(owner, "/preferences", "PUT", {
    favoriteShapeIds: [],
    alignmentGuides: true,
    showMinimap: false,
  });
});

it("shares modeling guidance per organization and reserves changes to its administrators", async () => {
  expect(
    (
      await request(
        owner,
        "/organization/modeling-guidance",
        "GET",
        undefined,
        organization,
      )
    ).json(),
  ).toEqual({ bpmn: false, archimate: false, grafcet: false, uml: false });
  expect(
    (
      await request(
        member,
        "/organization/modeling-guidance",
        "PUT",
        { bpmn: true, archimate: false, grafcet: true, uml: false },
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        outsider,
        "/organization/modeling-guidance",
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        owner,
        "/organization/modeling-guidance",
        "PUT",
        { bpmn: "yes", archimate: false, grafcet: false, uml: false },
        organization,
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(
        owner,
        "/organization/modeling-guidance",
        "PUT",
        { bpmn: true, archimate: false, grafcet: true, uml: false },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        member,
        "/organization/modeling-guidance",
        "GET",
        undefined,
        organization,
      )
    ).json(),
  ).toEqual({ bpmn: true, archimate: false, grafcet: true, uml: false });
  expect(
    (
      await request(
        outsider,
        "/organization/modeling-guidance",
        "GET",
        undefined,
        foreign,
      )
    ).json(),
  ).toEqual({ bpmn: false, archimate: false, grafcet: false, uml: false });
  expect(
    (
      await request(
        owner,
        "/organization/modeling-guidance",
        "PUT",
        { bpmn: false, archimate: false, grafcet: false, uml: false },
        organization,
      )
    ).statusCode,
  ).toBe(200);
});

it("offers organization languages to members and reserves changes to its administrators", async () => {
  const languages = async (user: typeof owner, org: string) =>
    (
      (await request(user, "/workspace")).json().organizations as {
        id: string;
        languages: unknown;
      }[]
    ).find((entry) => entry.id === org)?.languages;
  // A new organization offers every shipped language, French by default here.
  expect(await languages(member, organization)).toEqual({
    available: ["fr", "en", "es", "de"],
    default: "fr",
  });
  // An organization created before a language shipped keeps its own list after an upgrade.
  await admin.query(
    "UPDATE organizations SET available_locales=DEFAULT WHERE id=$1",
    [organization],
  );
  expect(await languages(member, organization)).toEqual({
    available: ["fr", "en", "es"],
    default: "fr",
  });
  const save = (user: typeof owner, body: unknown, org = organization) =>
    request(user, "/organization/languages", "PUT", body, org);
  expect(
    (await save(member, { available: ["en"], default: "en" })).statusCode,
  ).toBe(403);
  expect(
    (await save(outsider, { available: ["en"], default: "en" })).statusCode,
  ).toBe(403);
  for (const body of [
    { available: [], default: "fr" },
    { available: ["fr", "en"], default: "es" },
    { available: ["fr", "fr"], default: "fr" },
    { available: ["fr", "it"], default: "fr" },
    { available: ["fr"], default: "fr", organizationId: foreign },
  ])
    expect((await save(owner, body)).statusCode).toBe(400);
  const saved = await save(owner, { available: ["en", "es"], default: "en" });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toEqual({ available: ["en", "es"], default: "en" });
  expect(await languages(member, organization)).toEqual({
    available: ["en", "es"],
    default: "en",
  });
  // Another organization keeps its own choice.
  expect(await languages(outsider, foreign)).toEqual({
    available: ["fr", "en", "es", "de"],
    default: "fr",
  });
  expect(
    (await save(owner, { available: ["fr", "en", "es", "de"], default: "fr" }))
      .statusCode,
  ).toBe(200);
});

it("keeps a personal interface language that older clients do not send", async () => {
  expect((await request(member, "/workspace")).json().preferences.locale).toBe(
    "organization",
  );
  for (const body of [{ locale: "it" }, { locale: null }, { locale: "EN" }])
    expect(
      (await request(member, "/preferences", "PUT", body)).statusCode,
    ).toBe(400);
  expect(
    (await request(member, "/preferences", "PUT", { locale: "es" })).statusCode,
  ).toBe(200);
  expect(
    (await request(member, "/preferences", "PUT", { theme: "dark" }))
      .statusCode,
  ).toBe(200);
  expect((await request(member, "/workspace")).json().preferences.locale).toBe(
    "es",
  );
  await request(member, "/preferences", "PUT", {
    locale: "organization",
    theme: "system",
  });
});

it("persists preferences and scopes personal favorites", async () => {
  expect(
    (
      await request(owner, "/preferences", "PUT", {
        theme: "dark",
        density: "compact",
        themeColor: "violet",
      })
    ).statusCode,
  ).toBe(200);
  expect((await request(owner, "/workspace")).json().preferences).toEqual({
    theme: "dark",
    density: "compact",
    themeColor: "violet",
    showMinimap: false,
    alignmentGuides: true,
    favoriteShapeIds: [],
    motion: "full",
    locale: "organization",
    catalogView: "cards",
  });
  expect((await request(member, "/workspace")).json().preferences.theme).toBe(
    "system",
  );
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/permissions`,
        "POST",
        { userId: member.user.id, permission: "create_process" },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(member, "/overview", "GET", undefined, organization)).json()
      .favorites,
  ).toEqual([]);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}/processes`,
        "POST",
        { name: "Contributeur" },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}/categories`,
        "POST",
        { name: "refusé" },
        organization,
      )
    ).statusCode,
  ).toBe(403);
});
it("allows contributors to edit their own metadata without managing another owner’s process", async () => {
  const data = (
    await request(
      member,
      `/catalogs/${catalog}`,
      "GET",
      undefined,
      organization,
    )
  ).json();
  const own = data.processes.find(
    (p: { ownerId: string }) => p.ownerId === member.user.id,
  );
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}/processes/${own.id}`,
        "PUT",
        { name: own.name, status: own.status, version: own.version },
        organization,
      )
    ).statusCode,
  ).toBe(200);
  // Actif and À revoir need Modifier, not only Créer.
  const status = await request(
    member,
    `/catalogs/${catalog}/processes/${own.id}`,
    "PUT",
    { name: own.name, status: "review", version: own.version + 1 },
    organization,
  );
  expect(status.statusCode).toBe(403);
  expect(status.json().error).toBe("PROCESS_STATUS_FORBIDDEN");
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}/processes/${processId}`,
        "PUT",
        { name: "Forbidden", status: "active", version: 1 },
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}/subjects`,
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(403);
});
it("lets only the diagram owner or a catalog manager delete a diagram", async () => {
  const create = async (user: IdentitySession, name: string) => {
    const response = await request(
      user,
      `/catalogs/${catalog}/processes`,
      "POST",
      { name, ...(user === owner ? { status: "active" } : {}) },
      organization,
    );
    expect(response.statusCode).toBe(200);
    return response.json().id as string;
  };
  const context = async (user: IdentitySession, id: string) =>
    (
      await request(
        user,
        `/processes/${id}/context`,
        "GET",
        undefined,
        organization,
      )
    ).json();
  const remove = async (user: IdentitySession, id: string) =>
    (
      await request(
        user,
        `/catalogs/${catalog}/processes/${id}`,
        "DELETE",
        undefined,
        organization,
      )
    ).statusCode;
  // The member only holds "create_process" on this catalog.
  const others = await create(owner, "Schéma de l’administrateur");
  const own = await create(member, "Schéma du membre");
  const adopted = await create(member, "Schéma repris par l’administrateur");
  expect((await context(member, own)).deletable).toBe(true);
  expect((await context(member, others)).deletable).toBe(false);
  expect((await context(owner, own)).deletable).toBe(true);
  // The API applies the rule itself: hiding the button is not the protection.
  expect(await remove(member, others)).toBe(403);
  expect(await remove(member, own)).toBe(200);
  expect(await remove(owner, adopted)).toBe(200);
  expect(await remove(owner, others)).toBe(200);
  // A creator whose access role no longer edits diagrams loses the right.
  const kept = await create(member, "Schéma d’un créateur devenu lecteur");
  const readerRole = (
    await request(
      owner,
      "/access-roles",
      "POST",
      { name: "Lecteur de schémas", permissions: ["process.read"] },
      organization,
    )
  ).json().id as string;
  const assign = async (accessRoleId: string | null) =>
    (
      await request(
        owner,
        `/members/${member.user.id}`,
        "PUT",
        { role: "member", accessRoleId, roleIds: [] },
        organization,
      )
    ).statusCode;
  expect(await assign(readerRole)).toBe(200);
  // As a reader, their own Brouillon entry is hidden from them.
  expect(
    (
      await request(
        member,
        `/processes/${kept}/context`,
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(403);
  expect(await remove(member, kept)).toBe(403);
  expect(await assign(null)).toBe(200);
  expect(await remove(member, kept)).toBe(200);
  expect(
    (
      await request(
        owner,
        `/access-roles/${readerRole}`,
        "DELETE",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(200);
});
it("no longer serves the Reports and Views API removed from V1", async () => {
  for (const path of ["/reports", `/reports/${randomUUID()}`, "/views"])
    expect(
      (await request(owner, path, "GET", undefined, organization)).statusCode,
      path,
    ).toBe(404);
  expect(
    (
      await request(
        owner,
        "/reports/preview",
        "POST",
        { inventoryId: randomUUID(), selection: { kind: "all" } },
        organization,
      )
    ).statusCode,
  ).toBe(404);
});
it("enforces RLS and clears pool tenant context between transactions", async () => {
  await database.transaction(owner.user.id, foreign, async (sql) => {
    expect(
      (await sql.query("SELECT id FROM catalogs WHERE id=$1", [catalog]))
        .rowCount,
    ).toBe(0);
  });
  await database.transaction(owner.user.id, null, async (sql) => {
    expect((await sql.query("SELECT id FROM catalogs")).rowCount).toBe(0);
  });
  const events = await admin.query(
    "SELECT action FROM audit_events WHERE org_id=$1",
    [organization],
  );
  expect(events.rows.some((v) => v.action === "catalog.created")).toBe(true);
});
it("checks revoked sessions before business access", async () => {
  revoked.add(member.user.id);
  expect(
    (
      await request(
        member,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(401);
});

it("rejects stale catalog versions without overwriting concurrent changes", async () => {
  const current = (
    await request(owner, `/catalogs/${catalog}`, "GET", undefined, organization)
  ).json().catalog;
  const update = {
    name: current.name,
    description: "Première modification",
    icon: current.icon,
    libraryKeys: current.libraryKeys,
    version: current.version,
  };
  expect(
    (await request(owner, `/catalogs/${catalog}`, "PUT", update, organization))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}`,
        "PUT",
        { ...update, description: "Écrasement périmé" },
        organization,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    ).json().catalog.description,
  ).toBe("Première modification");
});

it("serves a warm catalog containing 200 metadata rows within the smoke performance budget", async () => {
  await admin.query(
    "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) SELECT $1,$2,gen_random_uuid(),$3,'Volume '||n,'draft' FROM generate_series(1,200) n",
    [organization, catalog, owner.user.id],
  );
  const started = performance.now();
  const response = await request(
    owner,
    `/catalogs/${catalog}`,
    "GET",
    undefined,
    organization,
  );
  const elapsed = performance.now() - started;
  expect(response.statusCode).toBe(200);
  expect(response.json().processes.length).toBe(202);
  expect(elapsed).toBeLessThan(2000);
  console.info(
    `Catalog 202 metadata rows: ${Math.round(elapsed)}ms (local/CI smoke, not a production load benchmark)`,
  );
});

it("refuses metadata beyond the declared bound rather than hiding stored processes", async () => {
  const count = await admin.query(
    "SELECT count(*)::int AS n FROM processes WHERE org_id=$1 AND catalog_id=$2",
    [organization, catalog],
  );
  await admin.query(
    "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) SELECT $1,$2,gen_random_uuid(),$3,'Capacity '||n,'draft' FROM generate_series(1,$4::int) n",
    [organization, catalog, owner.user.id, 1000 - count.rows[0].n],
  );
  const response = await request(
    owner,
    `/catalogs/${catalog}/processes`,
    "POST",
    { name: "Beyond capacity" },
    organization,
  );
  expect(response.statusCode).toBe(409);
  expect(response.json().error).toBe("CAPACITY_REACHED");
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    ).json().processes,
  ).toHaveLength(1000);
});

// This full isolation scenario performs many sequential HTTP/SQL checks over 1,000 rows.
// Its wall-clock allowance is distinct from the explicit warm-catalog performance budget.
it("paginates literal process searches without leaking foreign catalogs or personal favorites", async () => {
  const first = await request(
    owner,
    `/processes?catalogId=${catalog}&limit=24`,
    "GET",
    undefined,
    organization,
  );
  expect(first.statusCode).toBe(200);
  expect(first.json()).toMatchObject({ total: 1000, page: 1, limit: 24 });
  expect(first.json().processes).toHaveLength(24);
  expect(first.json().categories).toEqual([
    { id: category, name: "Production" },
  ]);
  const next = (
    await request(
      owner,
      `/processes?catalogId=${catalog}&limit=24&page=2`,
      "GET",
      undefined,
      organization,
    )
  ).json();
  expect(next.processes).toHaveLength(24);
  expect(
    next.processes.every(
      (p: { id: string }) =>
        !first.json().processes.some((q: { id: string }) => q.id === p.id),
    ),
  ).toBe(true);
  const favorites = (
    await request(
      owner,
      "/processes?favorites=true",
      "GET",
      undefined,
      organization,
    )
  ).json();
  expect(favorites.processes.map((p: { id: string }) => p.id)).toEqual([
    processId,
  ]);
  expect(favorites.total).toBe(1);
  const categorized = (
    await request(
      owner,
      `/processes?categoryId=${category}&status=review&mine=true`,
      "GET",
      undefined,
      organization,
    )
  ).json();
  expect(categorized.processes.map((p: { id: string }) => p.id)).toEqual([
    processId,
  ]);
  expect(
    (
      await request(
        owner,
        "/processes?search=%25_",
        "GET",
        undefined,
        organization,
      )
    ).json().total,
  ).toBe(0);
  expect(
    (
      await request(
        owner,
        "/processes?limit=51",
        "GET",
        undefined,
        organization,
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(
        outsider,
        `/processes?catalogId=${catalog}`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (await request(outsider, "/processes", "GET", undefined, foreign)).json(),
  ).toMatchObject({ total: 0, processes: [], categories: [] });
  revoked.delete(member.user.id);
  try {
    const mine = (
      await request(
        member,
        "/processes?mine=true",
        "GET",
        undefined,
        organization,
      )
    ).json();
    expect(mine.total).toBe(1);
    expect(mine.processes[0].ownerId).toBe(member.user.id);
    expect(
      (
        await request(
          member,
          "/processes?favorites=true",
          "GET",
          undefined,
          organization,
        )
      ).json().total,
    ).toBe(0);
    const granted = (
      await request(
        owner,
        `/catalogs/${catalog}`,
        "GET",
        undefined,
        organization,
      )
    )
      .json()
      .permissions.find((p: { userId: string }) => p.userId === member.user.id);
    expect(
      (
        await request(
          owner,
          `/catalogs/${catalog}/permissions/${granted.id}`,
          "DELETE",
          undefined,
          organization,
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await request(member, "/processes", "GET", undefined, organization)
      ).json().total,
    ).toBe(0);
    expect(
      (
        await request(
          member,
          `/processes?catalogId=${catalog}`,
          "GET",
          undefined,
          organization,
        )
      ).statusCode,
    ).toBe(403);
  } finally {
    revoked.add(member.user.id);
  }
}, 60_000);

it("rolls back account synchronization when the server projection violates its response contract", async () => {
  const previous = await admin.query(
    "SELECT name,preferences FROM accounts WHERE id=$1",
    [owner.user.id],
  );
  try {
    await admin.query(
      "UPDATE accounts SET name=$2,preferences=$3 WHERE id=$1",
      [
        owner.user.id,
        "Before synchronization",
        JSON.stringify({ theme: "malformed-secret" }),
      ],
    );
    const response = await request(owner, "/workspace");
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toBe("INTERNAL_ERROR");
    expect(response.body).not.toContain("malformed-secret");
    const saved = await admin.query("SELECT name FROM accounts WHERE id=$1", [
      owner.user.id,
    ]);
    expect(saved.rows[0].name).toBe("Before synchronization");
  } finally {
    await admin.query(
      "UPDATE accounts SET name=$2,preferences=$3 WHERE id=$1",
      [
        owner.user.id,
        previous.rows[0].name,
        JSON.stringify(previous.rows[0].preferences),
      ],
    );
  }
});
