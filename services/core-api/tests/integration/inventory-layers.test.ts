// Metamodel layers per organization. CRUD, version, rights, isolation, copy of the
// enterprise model's layers at installation, and the portable format.
import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  inventoriesSchema,
  inventoryLayersSchema,
  inventoryRepositorySchema,
  type InventoryLayers,
} from "@scalengi/contracts/extensions";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const database = createDatabase(process.env["TEST_DATABASE_URL"]!);
const admin = new pg.Pool({
  connectionString: process.env["TEST_ADMIN_DATABASE_URL"]!,
});
const runtime = new pg.Pool({
  connectionString: process.env["TEST_DATABASE_URL"]!,
});
const users = ["owner", "reader", "foreign"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true as const,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard" as const,
}));
const app = await createApp(
  {},
  {
    database,
    origin: "http://localhost",
    identity: {
      async session(cookie: string) {
        const user = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
const organizations: string[] = [];
let org = "",
  blank = "",
  foreign = "";
async function request(
  path: string,
  method = "GET",
  payload?: unknown,
  organization = org,
  user = users[0]!,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin: "http://localhost",
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}
async function create(
  name: string,
  metamodel: "enterprise" | "empty",
  user = users[0]!,
  locale: "fr" | "en" = "fr",
) {
  const response = await request(
    "/organizations",
    "POST",
    { name, metamodel, locale },
    "",
    user,
  );
  expect(response.statusCode, response.body).toBe(200);
  const id = response.json().id as string;
  organizations.push(id);
  return id;
}
async function layers(organization = org, user = users[0]!) {
  const response = await request(
    "/inventory/layers",
    "GET",
    undefined,
    organization,
    user,
  );
  expect(response.statusCode, response.body).toBe(200);
  return inventoryLayersSchema.parse(response.json());
}
function parsed(response: Awaited<ReturnType<typeof request>>) {
  expect(response.statusCode, response.body).toBe(200);
  return inventoryLayersSchema.parse(response.json());
}
async function newType(organization: string, name: string) {
  const id = randomUUID();
  const response = await request(
    `/inventories/${id}`,
    "PUT",
    {
      expectedVersion: null,
      definition: {
        id,
        name,
        description: "",
        icon: "boxes",
        color: "#2563eb",
        attributes: [
          {
            id: randomUUID(),
            key: "name",
            label: "Nom",
            type: "text",
            required: true,
          },
        ],
      },
    },
    organization,
  );
  expect(response.statusCode, response.body).toBe(200);
  return id;
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request("/workspace", "GET", undefined, "", user)).statusCode,
    ).toBe(200);
  org = await create("Couches entreprise", "enterprise");
  blank = await create("Couches vides", "empty");
  foreign = await create("Couches étrangères", "empty", users[2]!);
  for (const organization of [org, blank])
    expect(
      (
        await request(
          "/members",
          "POST",
          { email: users[1]!.user.email, role: "member", roleIds: [] },
          organization,
        )
      ).statusCode,
    ).toBe(200);
});
afterAll(async () => {
  await app.close();
  await database.close();
  await runtime.end();
  for (const table of [
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
    "inventory_layers",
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
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [organizations],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("copies the four layers of the enterprise model, in the organization's language", async () => {
  const current = await layers();
  expect(current.layers.map((l) => l.label)).toEqual([
    "Stratégie et transformation",
    "Architecture métier",
    "Applications et données",
    "Architecture technique",
  ]);
  expect(current.layers.every((l) => l.typeIds.length === 3)).toBe(true);
  expect(current.canEdit).toBe(true);
  const english = await create(
    "Layers in English",
    "enterprise",
    users[0],
    "en",
  );
  expect((await layers(english)).layers.map((l) => l.label)).toEqual([
    "Strategy and transformation",
    "Business architecture",
    "Applications and data",
    "Technical architecture",
  ]);
  // An empty organization starts without layers.
  expect((await layers(blank)).layers).toEqual([]);
});

it("creates, renames, orders, assigns and deletes layers under one version", async () => {
  let state: InventoryLayers = await layers(blank);
  const typeId = await newType(blank, "Capteurs");
  const first = randomUUID(),
    second = randomUUID();
  state = parsed(
    await request(
      `/inventory/layers/${first}`,
      "PUT",
      { label: "Terrain", expectedVersion: state.version },
      blank,
    ),
  );
  state = parsed(
    await request(
      `/inventory/layers/${second}`,
      "PUT",
      { label: "Pilotage", expectedVersion: state.version },
      blank,
    ),
  );
  expect(state.layers.map((l) => l.label)).toEqual(["Terrain", "Pilotage"]);
  // A stale version and a label already used (ignoring case) are refused.
  const stale = await request(
    `/inventory/layers/${first}`,
    "PUT",
    { label: "Usine", expectedVersion: state.version - 1 },
    blank,
  );
  expect(stale.statusCode).toBe(409);
  expect(stale.body).toContain("INVENTORY_LAYERS_VERSION_CONFLICT");
  const taken = await request(
    `/inventory/layers/${first}`,
    "PUT",
    { label: "pilotage", expectedVersion: state.version },
    blank,
  );
  expect(taken.statusCode).toBe(409);
  state = parsed(
    await request(
      `/inventory/layers/${first}`,
      "PUT",
      { label: "Usine", expectedVersion: state.version },
      blank,
    ),
  );
  state = parsed(
    await request(
      "/inventory/layers",
      "PUT",
      { ids: [second, first], expectedVersion: state.version },
      blank,
    ),
  );
  expect(state.layers.map((l) => l.label)).toEqual(["Pilotage", "Usine"]);
  // The order lists every layer exactly once.
  for (const ids of [[second], [second, second], [second, randomUUID()]])
    expect(
      (
        await request(
          "/inventory/layers",
          "PUT",
          { ids, expectedVersion: state.version },
          blank,
        )
      ).statusCode,
    ).toBe(400);
  state = parsed(
    await request(
      `/inventories/${typeId}/layer`,
      "PUT",
      { layerId: first, expectedVersion: state.version },
      blank,
    ),
  );
  expect(state.layers.find((l) => l.id === first)?.typeIds).toEqual([typeId]);
  expect(
    (
      await request(
        `/inventories/${typeId}/layer`,
        "PUT",
        { layerId: randomUUID(), expectedVersion: state.version },
        blank,
      )
    ).statusCode,
  ).toBe(400);
  // Assigning a layer does not change the type's own version.
  const types = inventoriesSchema.parse(
    (await request("/inventories", "GET", undefined, blank)).json(),
  ).inventories;
  expect(types.find((d) => d.id === typeId)?.version).toBe(1);
  // Deleting a layer keeps its types, now without a layer.
  state = parsed(
    await request(
      `/inventory/layers/${first}`,
      "DELETE",
      { expectedVersion: state.version },
      blank,
    ),
  );
  expect(state.layers.map((l) => l.label)).toEqual(["Pilotage"]);
  const kept = await admin.query(
    "SELECT layer_id FROM inventory_definitions WHERE org_id=$1 AND id=$2",
    [blank, typeId],
  );
  expect(kept.rows).toEqual([{ layer_id: null }]);
  expect(
    (
      await request(
        `/inventory/layers/${first}`,
        "DELETE",
        { expectedVersion: state.version },
        blank,
      )
    ).statusCode,
  ).toBe(404);
  // Positions copied from a partial model may have gaps: a new layer still goes last.
  await admin.query(
    "UPDATE inventory_layers SET position=position+5 WHERE org_id=$1",
    [blank],
  );
  state = parsed(
    await request(
      `/inventory/layers/${randomUUID()}`,
      "PUT",
      { label: "Dernière", expectedVersion: state.version },
      blank,
    ),
  );
  expect(state.layers.map((l) => l.label)).toEqual(["Pilotage", "Dernière"]);
  // Twenty layers at most.
  for (let n = state.layers.length; n < 20; n++)
    state = parsed(
      await request(
        `/inventory/layers/${randomUUID()}`,
        "PUT",
        { label: `Couche ${n}`, expectedVersion: state.version },
        blank,
      ),
    );
  expect(
    (
      await request(
        `/inventory/layers/${randomUUID()}`,
        "PUT",
        { label: "De trop", expectedVersion: state.version },
        blank,
      )
    ).statusCode,
  ).toBe(409);
  const audit = await admin.query(
    "SELECT count(*)::int AS n FROM audit_events WHERE org_id=$1 AND action LIKE 'inventory.layer%'",
    [blank],
  );
  expect(audit.rows[0].n).toBeGreaterThan(5);
});

it("lets readers see layers, administrators alone change them, and isolates organizations", async () => {
  const state = await layers(org, users[1]!);
  expect(state.canEdit).toBe(false);
  expect(state.layers).toHaveLength(4);
  const layer = state.layers[0]!;
  for (const [path, method, payload] of [
    [
      `/inventory/layers/${layer.id}`,
      "PUT",
      { label: "Piraté", expectedVersion: state.version },
    ],
    [
      `/inventory/layers/${layer.id}`,
      "DELETE",
      { expectedVersion: state.version },
    ],
    [
      "/inventory/layers",
      "PUT",
      {
        ids: state.layers.map((l) => l.id).reverse(),
        expectedVersion: state.version,
      },
    ],
    [
      `/inventories/${layer.typeIds[0]}/layer`,
      "PUT",
      { layerId: null, expectedVersion: state.version },
    ],
  ] as const)
    expect(
      (await request(path, method, payload, org, users[1]!)).statusCode,
    ).toBe(403);
  // A member of another organization reaches neither its layers nor its types.
  expect(
    (await request("/inventory/layers", "GET", undefined, org, users[2]!))
      .statusCode,
  ).toBe(403);
  const own = await layers(foreign, users[2]!);
  expect(
    (
      await request(
        `/inventory/layers/${layer.id}`,
        "PUT",
        { label: "Piraté", expectedVersion: own.version },
        foreign,
        users[2]!,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        `/inventories/${layer.typeIds[0]}/layer`,
        "PUT",
        { layerId: layer.id, expectedVersion: own.version + 1 },
        foreign,
        users[2]!,
      )
    ).statusCode,
  ).toBe(404);
  // The same id in another organization is another layer: the original is untouched.
  expect((await layers()).layers[0]!.label).toBe("Stratégie et transformation");
  const client = await runtime.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.org_id',$1,true),set_config('app.user_id',$2,true)",
      [org, users[2]!.user.id],
    );
    expect(
      (await client.query("SELECT id FROM inventory_layers")).rowCount,
    ).toBe(0);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});

it("adds the model later into existing layers and keeps layers in the portable format", async () => {
  const later = await create("Modèle ajouté plus tard", "empty");
  const before = await layers(later);
  const own = randomUUID();
  parsed(
    await request(
      `/inventory/layers/${own}`,
      "PUT",
      { label: "architecture MÉTIER", expectedVersion: before.version },
      later,
    ),
  );
  expect(
    (await request("/inventory/metamodel/default", "POST", {}, later))
      .statusCode,
  ).toBe(200);
  const state = await layers(later);
  // The layer of the same name is reused, the others follow it.
  expect(state.layers.map((l) => l.label)).toEqual([
    "architecture MÉTIER",
    "Stratégie et transformation",
    "Applications et données",
    "Architecture technique",
  ]);
  expect(state.layers[0]!.id).toBe(own);
  expect(state.layers[0]!.typeIds).toHaveLength(3);

  const exported = inventoryRepositorySchema.parse(
    (await request("/inventory/export")).json(),
  );
  expect(exported.layers?.map((l) => l.label)).toHaveLength(4);
  const target = await create("Import des couches", "empty");
  const imported = await request(
    "/inventory/import",
    "POST",
    { mode: "merge", repository: exported },
    target,
  );
  expect(imported.statusCode, imported.body).toBe(200);
  const copied = await layers(target);
  expect(copied.layers.map((l) => [l.label, l.typeIds.length])).toEqual(
    exported.layers!.map((l) => [l.label, l.typeIds.length]),
  );
  // A file written has no layers and still imports.
  const { layers: _layers, ...older } = exported;
  void _layers;
  const previous = await create("Ancien fichier", "empty");
  expect(
    (
      await request(
        "/inventory/import",
        "POST",
        { mode: "merge", repository: older },
        previous,
      )
    ).statusCode,
  ).toBe(200);
  expect((await layers(previous)).layers).toEqual([]);
});
