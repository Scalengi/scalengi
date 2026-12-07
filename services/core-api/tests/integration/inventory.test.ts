import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { type IdentitySession } from "@scalengi/contracts";
import {
  inventoriesSchema,
  inventoryPageSchema,
  inventoryRepositorySchema,
} from "@scalengi/contracts/extensions";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error("An isolated PostgreSQL database is required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "member", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, member, outsider] = [users[0]!, users[1]!, users[2]!];
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const user = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
let org: string, foreign: string;
const inventory = randomUUID(),
  first = randomUUID(),
  second = randomUUID();
const title = randomUUID(),
  critique = randomUUID(),
  cost = randomUUID();
const definition = {
  id: inventory,
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes: [
    { id: title, key: "title", label: "Titre", type: "text", required: true },
    {
      id: critique,
      key: "critical",
      label: "Critique",
      type: "boolean",
      required: false,
    },
    { id: cost, key: "cost", label: "Coût", type: "number", required: false },
  ],
};
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  organization = org,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  org = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Inventory recette",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Inventory étranger",
    })
  ).json().id;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: member.user.email,
        role: "member",
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "saved_reports",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
    "audit_events",
    "role_members",
    "business_roles",
    "memberships",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [[org, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("persists an organisation inventory and objects with server versions and restricts writes", async () => {
  expect(
    (
      await request(owner, `/inventories/${inventory}`, "PUT", {
        definition,
        expectedVersion: null,
      })
    ).statusCode,
  ).toBe(200);
  const a = await request(
    owner,
    `/inventories/${inventory}/objects/${first}`,
    "PUT",
    {
      values: { title: "CRM Client", critical: true, cost: 84000 },
      expectedVersion: null,
    },
  );
  expect(a.statusCode).toBe(200);
  expect(a.json().version).toBe(1);
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/objects/${second}`,
        "PUT",
        {
          values: { title: "ERP Finance", critical: false, cost: 120000 },
          expectedVersion: null,
        },
      )
    ).statusCode,
  ).toBe(200);
  const read = await request(member, "/inventories");
  expect(read.statusCode).toBe(200);
  expect(inventoriesSchema.parse(read.json()).canEdit).toBe(false);
  expect(
    (
      await request(
        member,
        `/inventories/${inventory}/objects/${first}`,
        "PUT",
        { values: { title: "forged" }, expectedVersion: 1 },
      )
    ).statusCode,
  ).toBe(403);
  const page = inventoryPageSchema.parse(
    (
      await request(
        member,
        `/inventories/${inventory}/objects?search=CRM&page=1&limit=24`,
      )
    ).json(),
  );
  expect(page.total).toBe(1);
  expect(page.items[0]?.id).toBe(first);
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/objects/${first}`,
        "PUT",
        { values: { title: "wrong", cost: "invalid" }, expectedVersion: 1 },
      )
    ).statusCode,
  ).toBe(400);
});
it("rejects tenant overrides and foreign access including direct RLS", async () => {
  expect((await request(outsider, "/inventories")).statusCode).toBe(403);
  expect(
    (
      await request(
        outsider,
        `/inventories/${inventory}/objects/${first}`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request(owner, `/inventories/${inventory}/objects/query`, "POST", {
        orgId: foreign,
      })
    ).statusCode,
  ).toBe(400);
  const rows = await database.transaction(outsider.user.id, foreign, (sql) =>
    sql.query("SELECT id FROM inventory_objects WHERE id=$1", [first]),
  );
  expect(rows.rowCount).toBe(0);
  const nonmember = await database.transaction(outsider.user.id, org, (sql) =>
    sql.query("SELECT id FROM inventory_objects"),
  );
  expect(nonmember.rowCount).toBe(0);
});
it("detects concurrent object writes and incompatible schema changes without overwriting", async () => {
  const writes = await Promise.all(
    ["CRM A", "CRM B"].map((name) =>
      request(owner, `/inventories/${inventory}/objects/${first}`, "PUT", {
        values: { title: name, critical: true, cost: 84000 },
        expectedVersion: 1,
      }),
    ),
  );
  expect(writes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(
    (await request(owner, `/inventories/${inventory}/objects/${first}`)).json()
      .version,
  ).toBe(2);
  const invalid = {
    ...definition,
    attributes: definition.attributes.map((a) =>
      a.id === cost ? { ...a, type: "boolean" } : a,
    ),
  };
  expect(
    (
      await request(owner, `/inventories/${inventory}`, "PUT", {
        definition: invalid,
        expectedVersion: 1,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(owner, `/inventories/${inventory}`, "PUT", {
        definition,
        expectedVersion: 9,
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(owner, "/inventories")).json().inventories[0].version,
  ).toBe(1);
});
it("validates relations and cardinalities, resolves titles and protects used objects", async () => {
  const linked = randomUUID(),
    attr = randomUUID(),
    item = randomUUID();
  const d = {
    ...definition,
    id: linked,
    name: "Capacités",
    attributes: [
      definition.attributes[0],
      {
        id: attr,
        key: "application",
        label: "Application",
        type: "relation",
        required: false,
        relationInventoryId: inventory,
        relationCardinality: "single",
      },
    ],
  };
  expect(
    (
      await request(owner, `/inventories/${linked}`, "PUT", {
        definition: d,
        expectedVersion: null,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/inventories/${linked}/objects/${item}`, "PUT", {
        values: { title: "Client", application: [first, second] },
        expectedVersion: null,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(owner, `/inventories/${linked}/objects/${item}`, "PUT", {
        values: { title: "Client", application: randomUUID() },
        expectedVersion: null,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(owner, `/inventories/${linked}/objects/${item}`, "PUT", {
        values: { title: "Client", application: first },
        expectedVersion: null,
      })
    ).statusCode,
  ).toBe(200);
  const page = inventoryPageSchema.parse(
    (await request(member, `/inventories/${linked}/objects`)).json(),
  );
  expect(page.titles[first]).toMatch(/^CRM /);
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/objects/${first}`,
        "DELETE",
        { expectedVersion: 2 },
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(owner, `/inventories/${linked}/objects/${item}`, "DELETE", {
        expectedVersion: 1,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/inventories/${linked}`, "DELETE", {
        expectedVersion: 1,
      })
    ).statusCode,
  ).toBe(200);
});
it("imports atomically, preserves IDs and timestamps and refuses existing IDs", async () => {
  const id = randomUUID(),
    item = randomUUID(),
    date = new Date().toISOString();
  const repository = inventoryRepositorySchema.parse({
    schemaVersion: 1,
    id: randomUUID(),
    name: "Import",
    createdAt: date,
    updatedAt: date,
    inventories: [
      {
        ...definition,
        id,
        name: "Import application",
        createdAt: date,
        updatedAt: date,
      },
    ],
    items: [
      {
        id: item,
        inventoryId: id,
        values: { title: "Imported", cost: "wrong" },
        createdAt: date,
        updatedAt: date,
      },
    ],
  });
  expect(
    (
      await request(owner, "/inventory/import", "POST", {
        mode: "merge",
        repository,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, "/inventories"))
      .json()
      .inventories.some((d: { id: string }) => d.id === id),
  ).toBe(false);
  repository.items[0]!.values = {
    title: "Imported",
    cost: 42,
  };
  expect(
    (
      await request(owner, "/inventory/import", "POST", {
        mode: "merge",
        repository,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, "/inventory/import", "POST", {
        mode: "merge",
        repository,
      })
    ).statusCode,
  ).toBe(409);
  const exported = (await request(member, "/inventory/export")).json();
  expect(
    exported.items.find((o: { id: string }) => o.id === item).values.cost,
  ).toBe(42);
  expect(
    new Date(
      exported.items.find((o: { id: string }) => o.id === item).createdAt,
    ).toISOString(),
  ).toBe(date);
});
it("imports a larger inventory and paginates it", async () => {
  const id = randomUUID(),
    date = new Date().toISOString();
  const repository = {
    schemaVersion: 1,
    id: randomUUID(),
    name: "Volume de recette",
    createdAt: date,
    updatedAt: date,
    inventories: [
      {
        ...definition,
        id,
        name: "Volume de recette",
        createdAt: date,
        updatedAt: date,
      },
    ],
    items: Array.from({ length: 501 }, (_, index) => ({
      id: randomUUID(),
      inventoryId: id,
      values: { title: `Objet ${index}`, critical: index === 0, cost: index },
      createdAt: date,
      updatedAt: date,
    })),
  };
  const started = performance.now();
  expect(
    (
      await request(owner, "/inventory/import", "POST", {
        mode: "merge",
        repository,
      })
    ).statusCode,
  ).toBe(200);
  const page = inventoryPageSchema.parse(
    (
      await request(member, `/inventories/${id}/objects?page=2&limit=24`)
    ).json(),
  );
  expect(page.total).toBe(501);
  expect(page.items).toHaveLength(24);
  console.info(
    `Inventory diagnostic: import 501 objects and pagination in ${Math.round(performance.now() - started)} ms (local disposable database)`,
  );
});
it("stores attribute groups and validates dates, links and choices", async () => {
  const typed = randomUUID(),
    object = randomUUID(),
    group = randomUUID(),
    active = randomUUID(),
    retired = randomUUID(),
    hr = randomUUID();
  const attributes = [
    {
      id: randomUUID(),
      key: "title",
      label: "Nom",
      type: "text",
      required: true,
      groupId: group,
    },
    {
      id: randomUUID(),
      key: "status",
      label: "Statut",
      type: "choice",
      required: false,
      choiceCardinality: "single",
      options: [
        { id: active, label: "Actif" },
        { id: retired, label: "Retiré" },
      ],
      groupId: group,
    },
    {
      id: randomUUID(),
      key: "tags",
      label: "Étiquettes",
      type: "choice",
      required: false,
      choiceCardinality: "multiple",
      options: [{ id: hr, label: "RH" }],
    },
    {
      id: randomUUID(),
      key: "since",
      label: "Depuis",
      type: "date",
      required: false,
    },
    {
      id: randomUUID(),
      key: "site",
      label: "Site",
      type: "url",
      required: false,
    },
  ];
  const typedDefinition = {
    ...definition,
    id: typed,
    name: "Typed",
    attributes,
    attributeGroups: [{ id: group, label: "Général" }],
  };
  const saved = await request(owner, `/inventories/${typed}`, "PUT", {
    definition: typedDefinition,
    expectedVersion: null,
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.json().attributeGroups).toEqual([
    { id: group, label: "Général" },
  ]);
  const listed = inventoriesSchema.parse(
    (await request(member, "/inventories")).json(),
  );
  expect(
    listed.inventories.find((d) => d.id === typed)?.attributes[1]?.groupId,
  ).toBe(group);
  // A group that does not exist, or options on a text attribute, are refused.
  for (const broken of [
    { ...typedDefinition, attributeGroups: [] },
    {
      ...typedDefinition,
      attributes: [{ ...attributes[0], options: [{ id: hr, label: "RH" }] }],
    },
  ])
    expect(
      (
        await request(owner, `/inventories/${typed}`, "PUT", {
          definition: broken,
          expectedVersion: 1,
        })
      ).statusCode,
    ).toBe(400);
  const put = (
    values: Record<string, unknown>,
    expectedVersion: number | null,
  ) =>
    request(owner, `/inventories/${typed}/objects/${object}`, "PUT", {
      values,
      expectedVersion,
    });
  const good = {
    title: "CRM",
    status: active,
    tags: [hr],
    since: "2024-02-29",
    site: "https://crm.example.com/app",
  };
  expect((await put(good, null)).statusCode).toBe(200);
  for (const bad of [
    { since: "2026-02-30" },
    { since: "15/03/2024" },
    { site: "javascript:alert(1)" },
    { status: hr },
    { status: [active] },
    { tags: hr },
    { tags: [hr, hr] },
  ]) {
    const refused = await put({ ...good, ...bad }, 1);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe("INVENTORY_VALUE_INVALID");
  }
  // A choice filters like a relation; the search never matches option ids.
  const filtered = await request(
    owner,
    `/inventories/${typed}/objects/query`,
    "POST",
    {
      filters: [{ field: "status", op: "includes_any", value: [active] }],
    },
  );
  expect(filtered.statusCode).toBe(200);
  expect(filtered.json().total).toBe(1);
  const searched = inventoryPageSchema.parse(
    (
      await request(
        owner,
        `/inventories/${typed}/objects?search=${active.slice(0, 8)}&page=1&limit=24`,
      )
    ).json(),
  );
  expect(searched.total).toBe(0);
  // Removing an option still in use is an incompatible change.
  expect(
    (
      await request(owner, `/inventories/${typed}`, "PUT", {
        definition: {
          ...typedDefinition,
          attributes: attributes.map((a) =>
            a.key === "status"
              ? { ...a, options: [{ id: retired, label: "Retiré" }] }
              : a,
          ),
        },
        expectedVersion: 1,
      })
    ).statusCode,
  ).toBe(400);
  // The groups travel with the repository export.
  const exported = inventoryRepositorySchema.parse(
    (await request(owner, "/inventory/export")).json(),
  );
  expect(
    exported.inventories.find((d) => d.id === typed)?.attributeGroups,
  ).toEqual([{ id: group, label: "Général" }]);
});
it("re-evaluates membership on inventory data after revocation", async () => {
  expect(
    (await request(owner, `/members/${member.user.id}`, "DELETE")).statusCode,
  ).toBe(200);
  expect((await request(member, "/inventories")).statusCode).toBe(403);
});
