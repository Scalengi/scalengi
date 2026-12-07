/**
 * Inventory lists (ADR 0034): server-side filters and sort, saved list views
 * and bulk changes, under organization isolation and access roles.
 */
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  type IdentitySession,
  inventoryBulkResultSchema,
  inventoryListViewSchema,
  inventoryListViewsSchema,
  inventoryPageSchema,
} from "@scalengi/contracts";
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
  owners = randomUUID();
const people = [randomUUID(), randomUUID()];
const objects = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const attribute = (key: string, type: string, extra = {}) => ({
  id: randomUUID(),
  key,
  label: key,
  type,
  required: key === "title",
  ...extra,
});
const ownersDefinition = {
  id: owners,
  name: "Responsables",
  description: "",
  icon: "users",
  color: "#7c3aed",
  attributes: [attribute("title", "text")],
};
const definition = {
  id: inventory,
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes: [
    attribute("title", "text"),
    attribute("cost", "number"),
    attribute("critical", "boolean"),
    attribute("owner", "relation", {
      relationInventoryId: owners,
      relationCardinality: "single",
    }),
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
const query = async (body: Record<string, unknown>, user = owner) => {
  const response = await request(
    user,
    `/inventories/${inventory}/objects/query`,
    "POST",
    body,
  );
  expect(response.statusCode, response.body).toBe(200);
  return inventoryPageSchema.parse(response.json());
};
const titles = (page: { items: { values: Record<string, unknown> }[] }) =>
  page.items.map((item) => item.values["title"]);

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  org = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Listes recette",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Listes étranger",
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
  for (const d of [ownersDefinition, definition]) {
    const saved = await request(owner, `/inventories/${d.id}`, "PUT", {
      definition: d,
      expectedVersion: null,
    });
    expect(saved.statusCode, saved.body).toBe(200);
  }
  for (const [index, person] of people.entries())
    expect(
      (
        await request(
          owner,
          `/inventories/${owners}/objects/${person}`,
          "PUT",
          {
            values: { title: `Personne ${index}` },
            expectedVersion: null,
          },
        )
      ).statusCode,
    ).toBe(200);
  const rows = [
    { title: "CRM", cost: 300, critical: true, owner: people[0] },
    { title: "ERP", cost: 1200, critical: true, owner: people[1] },
    { title: "Wiki", cost: 20, critical: false, owner: null },
    { title: "Paie", cost: null, critical: false, owner: people[0] },
  ];
  for (const [index, values] of rows.entries())
    expect(
      (
        await request(
          owner,
          `/inventories/${inventory}/objects/${objects[index]}`,
          "PUT",
          { values, expectedVersion: null },
        )
      ).statusCode,
    ).toBe(200);
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "inventory_list_views",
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

it("filters and sorts on the server, with typed comparisons", async () => {
  expect(
    titles(await query({ sort: [{ field: "cost", direction: "desc" }] })),
  ).toEqual(["ERP", "CRM", "Wiki", "Paie"]);
  expect(
    titles(await query({ sort: [{ field: "title", direction: "asc" }] })),
  ).toEqual(["CRM", "ERP", "Paie", "Wiki"]);
  const expensive = await query({
    filters: [{ field: "cost", op: "between", value: [100, 2000] }],
    sort: [{ field: "cost", direction: "asc" }],
  });
  expect(titles(expensive)).toEqual(["CRM", "ERP"]);
  expect(expensive.total).toBe(2);
  expect(
    titles(
      await query({
        filters: [
          { field: "critical", op: "is", value: false },
          { field: "owner", op: "includes_any", value: [people[0]] },
        ],
      }),
    ),
  ).toEqual(["Paie"]);
  expect(
    new Set(
      titles(
        await query({
          match: "any",
          filters: [
            { field: "cost", op: "empty" },
            { field: "title", op: "contains", value: "wik" },
          ],
        }),
      ),
    ),
  ).toEqual(new Set(["Paie", "Wiki"]));
  const injection = await query({
    filters: [{ field: "title", op: "equals", value: "x' OR '1'='1" }],
  });
  expect(injection.total).toBe(0);
  const paged = await query({
    sort: [{ field: "title", direction: "asc" }],
    limit: 2,
    page: 2,
  });
  expect(titles(paged)).toEqual(["Paie", "Wiki"]);
  expect(paged.total).toBe(4);
});

it("rejects unknown fields, mismatched operators and relation sorts", async () => {
  for (const body of [
    { filters: [{ field: "missing", op: "empty" }] },
    { filters: [{ field: "title", op: "lt", value: 1 }] },
    { filters: [{ field: "critical", op: "contains", value: "x" }] },
    { sort: [{ field: "owner", direction: "asc" }] },
  ]) {
    const response = await request(
      owner,
      `/inventories/${inventory}/objects/query`,
      "POST",
      body,
    );
    expect(response.statusCode, JSON.stringify(body)).toBe(400);
  }
});

it("isolates organizations and keeps the query read-only", async () => {
  const response = await request(
    outsider,
    `/inventories/${inventory}/objects/query`,
    "POST",
    {},
    foreign,
  );
  expect([403, 404]).toContain(response.statusCode);
  // The plain list keeps working beside sorted queries (same statement cache).
  const plain = await request(
    member,
    `/inventories/${inventory}/objects?search=&page=1&limit=24`,
  );
  expect(plain.statusCode, plain.body).toBe(200);
  expect((await query({}, member)).total).toBe(4);
});

it("saves private and shared list views under the access roles", async () => {
  const settings = {
    filters: [{ field: "critical", op: "is", value: true }],
    match: "all",
    sort: [{ field: "cost", direction: "desc" }],
    columns: ["cost", "owner"],
  };
  const personal = randomUUID();
  const saved = await request(
    member,
    `/inventories/${inventory}/list-views/${personal}`,
    "PUT",
    {
      name: "Mes critiques",
      visibility: "private",
      settings,
      expectedVersion: null,
    },
  );
  expect(saved.statusCode, saved.body).toBe(200);
  expect(inventoryListViewSchema.parse(saved.json()).owned).toBe(true);
  // D2: sharing with the organization needs inventory.configure.
  const shared = await request(
    member,
    `/inventories/${inventory}/list-views/${randomUUID()}`,
    "PUT",
    {
      name: "Pour tous",
      visibility: "organization",
      settings,
      expectedVersion: null,
    },
  );
  expect(shared.statusCode).toBe(403);
  const organization = randomUUID();
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/list-views/${organization}`,
        "PUT",
        {
          name: "Applications critiques",
          visibility: "organization",
          settings,
          expectedVersion: null,
        },
      )
    ).statusCode,
  ).toBe(200);
  const seen = inventoryListViewsSchema.parse(
    (await request(owner, `/inventories/${inventory}/list-views`)).json(),
  ).views;
  expect(seen.map((v) => v.id)).toEqual([organization]);
  const memberViews = inventoryListViewsSchema.parse(
    (await request(member, `/inventories/${inventory}/list-views`)).json(),
  ).views;
  expect(new Set(memberViews.map((v) => v.id))).toEqual(
    new Set([personal, organization]),
  );
  expect(memberViews.find((v) => v.id === organization)?.owned).toBe(false);
  // Only its owner changes or removes a view, with the current version.
  expect(
    (
      await request(
        member,
        `/inventories/${inventory}/list-views/${organization}`,
        "DELETE",
        {
          expectedVersion: 1,
        },
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        member,
        `/inventories/${inventory}/list-views/${personal}`,
        "PUT",
        {
          name: "Renommée",
          visibility: "private",
          settings,
          expectedVersion: 7,
        },
      )
    ).statusCode,
  ).toBe(409);
  const unknownColumn = await request(
    member,
    `/inventories/${inventory}/list-views/${randomUUID()}`,
    "PUT",
    {
      name: "Colonne inconnue",
      visibility: "private",
      settings: { ...settings, columns: ["missing"] },
      expectedVersion: null,
    },
  );
  expect(unknownColumn.statusCode).toBe(400);
  expect(
    (
      await request(
        member,
        `/inventories/${inventory}/list-views/${personal}`,
        "DELETE",
        {
          expectedVersion: 1,
        },
      )
    ).statusCode,
  ).toBe(200);
});

it("applies bulk changes atomically, with each object's checks", async () => {
  const page = await query({ sort: [{ field: "title", direction: "asc" }] });
  const byTitle = Object.fromEntries(
    page.items.map((i) => [i.values["title"], i]),
  );
  const crm = byTitle["CRM"]!,
    wiki = byTitle["Wiki"]!;
  // A stale version cancels the whole change.
  const conflict = await request(
    owner,
    `/inventories/${inventory}/objects/bulk`,
    "POST",
    {
      items: [
        { id: crm.id, expectedVersion: crm.version },
        { id: wiki.id, expectedVersion: wiki.version + 5 },
      ],
      set: { critical: true },
    },
  );
  expect(conflict.statusCode).toBe(409);
  expect(
    (await query({ filters: [{ field: "critical", op: "is", value: true }] }))
      .total,
  ).toBe(2);
  const done = await request(
    owner,
    `/inventories/${inventory}/objects/bulk`,
    "POST",
    {
      items: [
        { id: crm.id, expectedVersion: crm.version },
        { id: wiki.id, expectedVersion: wiki.version },
      ],
      set: { cost: 10 },
    },
  );
  expect(done.statusCode, done.body).toBe(200);
  expect(inventoryBulkResultSchema.parse(done.json()).count).toBe(2);
  expect(
    titles(
      await query({
        filters: [{ field: "cost", op: "eq", value: 10 }],
        sort: [{ field: "title", direction: "asc" }],
      }),
    ),
  ).toEqual(["CRM", "Wiki"]);
  for (const body of [
    {
      items: [{ id: crm.id, expectedVersion: crm.version + 1 }],
      set: { cost: 1, critical: true },
    },
    {
      items: [{ id: crm.id, expectedVersion: crm.version + 1 }],
      set: { missing: 1 },
    },
  ])
    expect(
      (
        await request(
          owner,
          `/inventories/${inventory}/objects/bulk`,
          "POST",
          body,
        )
      ).statusCode,
    ).toBe(400);
});
