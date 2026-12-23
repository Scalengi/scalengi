import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  inventoriesSchema,
  inventoryRepositorySchema,
  metamodelPresetSchema,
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
const users = ["owner", "reader", "foreign", "fault"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true as const,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard" as const,
}));
const deps = {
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
};
const app = await createApp({}, deps),
  second = await createApp({}, deps);
const organizations: string[] = [];
let org = "",
  empty = "",
  foreign = "";
async function request(
  path: string,
  method = "GET",
  payload?: unknown,
  organization = org,
  user = users[0]!,
  server = app,
) {
  return server.inject({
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
  metamodel?: "empty" | "enterprise",
  user = users[0]!,
  locale?: "fr" | "en" | "es" | "de",
) {
  const response = await request(
    "/organizations",
    "POST",
    {
      name,
      ...(metamodel ? { metamodel } : {}),
      ...(locale ? { locale } : {}),
    },
    "",
    user,
  );
  expect(response.statusCode, response.body).toBe(200);
  const id = response.json().id as string;
  organizations.push(id);
  return id;
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request("/workspace", "GET", undefined, "", user)).statusCode,
    ).toBe(200);
  // the enterprise metamodel is installed only on request.
  org = await create("Métamodèle entreprise", "enterprise");
  empty = await create("Initialisation concurrente", "empty");
  foreign = await create("Métamodèle étranger", "empty", users[2]!);
  expect(
    (
      await request("/members", "POST", {
        email: users[1]!.user.email,
        role: "member",
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
});
afterAll(async () => {
  await app.close();
  await second.close();
  await database.close();
  await runtime.end();
  for (const table of [
    "saved_reports",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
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
it("initializes twelve connected types, fields and no invented business objects in a new organisation", async () => {
  const defs = inventoriesSchema.parse(
    (await request("/inventories")).json(),
  ).inventories;
  expect(defs).toHaveLength(12);
  expect(
    defs.reduce(
      (n, d) => n + d.attributes.filter((a) => a.type === "relation").length,
      0,
    ),
  ).toBe(40);
  const application = defs.find((d) => d.name === "Applications")!;
  expect(application.attributes.map((a) => a.key)).toEqual(
    expect.arrayContaining([
      "name",
      "description",
      "lifecycle",
      "businessCriticality",
      "functionalFit",
      "technicalFit",
      "components",
      "dataObjects",
      "organizations",
    ]),
  );
  const row = await admin.query(
    "SELECT count(*)::int AS n FROM inventory_objects WHERE org_id=$1",
    [org],
  );
  expect(row.rows[0].n).toBe(0);
  expect(
    metamodelPresetSchema.parse(
      (await request("/inventory/metamodel/default")).json(),
    ).availability,
  ).toBe("installed");
});
it("creates the organization and its initial model in the creator's language", async () => {
  for (const [locale, objectives, name, preset] of [
    ["en", "Objectives", "Name", "Enterprise architecture"],
    ["es", "Objetivos", "Nombre", "Arquitectura empresarial"],
    ["de", "Ziele", "Name", "Unternehmensarchitektur"],
  ] as const) {
    const created = await create(
      `Langue ${locale}`,
      "enterprise",
      users[0],
      locale,
    );
    const workspace = (
      await request("/workspace", "GET", undefined, "")
    ).json() as {
      organizations: { id: string; languages: { default: string } }[];
    };
    expect(
      workspace.organizations.find((o) => o.id === created)?.languages.default,
    ).toBe(locale);
    const defs = inventoriesSchema.parse(
      (await request("/inventories", "GET", undefined, created)).json(),
    ).inventories;
    expect(defs).toHaveLength(12);
    const goals = defs.find((d) => d.name === objectives)!;
    expect(goals.attributes.find((a) => a.key === "name")?.label).toBe(name);
    // Ids and keys are those of the French source: imports and reports keep working.
    const source = inventoriesSchema.parse(
      (await request("/inventories")).json(),
    ).inventories;
    expect(defs.map((d) => d.id).sort()).toEqual(
      source.map((d) => d.id).sort(),
    );
    // No French text left: every name and label differs from the French organization's.
    const french = new Set(
      source.flatMap((d) => [d.name, ...d.attributes.map((a) => a.label)]),
    );
    const shared = [
      "Description",
      "Alias",
      "Budget",
      "Classification",
      "Applications",
      "Initiatives",
      "Interfaces",
      "Parent",
    ];
    expect(
      defs
        .flatMap((d) => [d.name, ...d.attributes.map((a) => a.label)])
        .filter((text) => french.has(text) && !shared.includes(text)),
    ).toEqual([]);
    const preview = metamodelPresetSchema.parse(
      (
        await request("/inventory/metamodel/default", "GET", undefined, created)
      ).json(),
    );
    expect(preview.name).toBe(preset);
    expect(preview.availability).toBe("installed");
  }
  // Without a language (older client), French as before.
  const workspace = (await request("/workspace", "GET", undefined, "")).json()
    .organizations as { id: string; languages: { default: string } }[];
  expect(workspace.find((o) => o.id === org)?.languages.default).toBe("fr");
});
it("serializes concurrent installation and retries without overwriting later administrator changes", async () => {
  const responses = await Promise.all([
    request("/inventory/metamodel/default", "POST", {}, empty),
    request(
      "/inventory/metamodel/default",
      "POST",
      {},
      empty,
      users[0]!,
      second,
    ),
  ]);
  for (const response of responses) {
    expect(response.statusCode, response.body).toBe(200);
    expect(inventoriesSchema.parse(response.json()).inventories).toHaveLength(
      12,
    );
  }
  const before = inventoriesSchema
    .parse(responses[0]!.json())
    .inventories.find((d) => d.name === "Applications")!;
  const {
    version,
    createdAt: _created,
    updatedAt: _updated,
    // Who may see the inventory is not part of its definition.
    restricted: _restricted,
    linksOnly: _linksOnly,
    access: _access,
    // Whether an OData feed drives it is read-only too.
    fed: _fed,
    // Whether the reader writes its objects, read-only too.
    editable: _editable,
    ...definition
  } = before;
  void _created;
  void _updated;
  void _restricted;
  void _linksOnly;
  void _access;
  void _fed;
  void _editable;
  const edited = await request(
    `/inventories/${before.id}`,
    "PUT",
    {
      expectedVersion: version,
      definition: {
        ...definition,
        description: "Notre description personnalisée",
      },
    },
    empty,
  );
  expect(edited.statusCode, edited.body).toBe(200);
  const retry = await request(
    "/inventory/metamodel/default",
    "POST",
    {},
    empty,
  );
  const current = inventoriesSchema
    .parse(retry.json())
    .inventories.find((d) => d.id === before.id)!;
  expect(current.description).toBe("Notre description personnalisée");
  expect(current.version).toBe(version + 1);
  const audit = await admin.query(
    "SELECT count(*)::int AS n FROM audit_events WHERE org_id=$1 AND action='inventory.metamodel.initialized'",
    [empty],
  );
  expect(audit.rows[0].n).toBe(1);
});
it("requires administrator, organisation membership and CSRF independently from the visible tabs", async () => {
  expect(
    (
      await request(
        "/inventory/metamodel/default",
        "GET",
        undefined,
        org,
        users[1]!,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await request("/inventory/metamodel/default", "POST", {}, org, users[1]!))
      .statusCode,
  ).toBe(403);
  expect(
    (await request("/inventory/metamodel/default", "GET", undefined, foreign))
      .statusCode,
  ).toBe(403);
  const noCsrf = await app.inject({
    url: "/api/v1/inventory/metamodel/default",
    method: "POST",
    headers: {
      cookie: `scalengi_session=${users[0]!.user.id}`,
      origin: "http://localhost",
      "x-organization-id": org,
    },
    payload: {},
  });
  expect(noCsrf.statusCode).toBe(403);
  const client = await runtime.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.org_id',$1,true),set_config('app.user_id',$2,true)",
      [org, users[2]!.user.id],
    );
    expect(
      (
        await client.query(
          "SELECT id FROM inventory_definitions WHERE org_id=$1",
          [org],
        )
      ).rowCount,
    ).toBe(0);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});
it("rejects conflicting and partial existing schemas without adding or replacing any type", async () => {
  const id = await create("Conflit de noms", "empty"),
    typeId = randomUUID();
  expect(
    (
      await request(
        `/inventories/${typeId}`,
        "PUT",
        {
          expectedVersion: null,
          definition: {
            id: typeId,
            name: "Applications",
            description: "À préserver",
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
        id,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request("/inventory/metamodel/default", "GET", undefined, id)).json()
      .availability,
  ).toBe("conflict");
  expect(
    (await request("/inventory/metamodel/default", "POST", {}, id)).statusCode,
  ).toBe(409);
  const existing = (await request("/inventories", "GET", undefined, id)).json()
    .inventories;
  expect(existing).toHaveLength(1);
  expect(existing[0].description).toBe("À préserver");
  const partial = await create("Installation partielle", "empty");
  const preset = metamodelPresetSchema.parse(
    (
      await request("/inventory/metamodel/default", "GET", undefined, partial)
    ).json(),
  );
  const category = preset.definitions.find(
    (d) => d.name === "Catégories technologiques",
  )!;
  expect(
    (
      await request(
        `/inventories/${category.id}`,
        "PUT",
        { expectedVersion: null, definition: category },
        partial,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("/inventory/metamodel/default", "GET", undefined, partial)
    ).json().availability,
  ).toBe("partial");
  expect(
    (await request("/inventory/metamodel/default", "POST", {}, partial))
      .statusCode,
  ).toBe(409);
  expect(
    (await request("/inventories", "GET", undefined, partial)).json()
      .inventories,
  ).toHaveLength(1);
});
it("round-trips all definitions and typed relations through the existing portable format", async () => {
  const repository = inventoryRepositorySchema.parse(
    (await request("/inventory/export")).json(),
  );
  const destination = await create("Import d’un modèle initial", "empty");
  const imported = await request(
    "/inventory/import",
    "POST",
    { mode: "merge", repository },
    destination,
  );
  expect(imported.statusCode, imported.body).toBe(200);
  const result = inventoryRepositorySchema.parse(
    (await request("/inventory/export", "GET", undefined, destination)).json(),
  );
  expect(result.inventories).toEqual(repository.inventories);
  expect(result.items).toEqual([]);
  const client = await runtime.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.org_id',$1,true),set_config('app.user_id',$2,true)",
      [destination, users[0]!.user.id],
    );
    expect(
      (
        await client.query(
          "SELECT * FROM inventory_relation_types WHERE org_id=$1",
          [destination],
        )
      ).rowCount,
    ).toBe(40);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});
// The fault trigger is DDL: it waits for the other test files that hold inventory locks.
it("rolls back the organisation, membership and all preset rows when initialization fails midway", async () => {
  const trigger = `metamodel_fault_${randomUUID().replaceAll("-", "")}`;
  await admin.query(
    `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name='Composants IT' AND EXISTS(SELECT 1 FROM organizations WHERE id=NEW.org_id AND creator_id='${users[3]!.user.id}'::uuid) THEN RAISE EXCEPTION 'synthetic preset failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${trigger} BEFORE INSERT ON inventory_definitions FOR EACH ROW EXECUTE FUNCTION ${trigger}()`,
  );
  try {
    const response = await request(
      "/organizations",
      "POST",
      { name: "Création à annuler", metamodel: "enterprise" },
      "",
      users[3]!,
    );
    expect(response.statusCode).toBe(500);
    expect(
      (
        await admin.query("SELECT id FROM organizations WHERE creator_id=$1", [
          users[3]!.user.id,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await admin.query("SELECT org_id FROM memberships WHERE user_id=$1", [
          users[3]!.user.id,
        ])
      ).rowCount,
    ).toBe(0);
  } finally {
    await admin.query(
      `DROP TRIGGER ${trigger} ON inventory_definitions; DROP FUNCTION ${trigger}()`,
    );
  }
}, 30_000);
