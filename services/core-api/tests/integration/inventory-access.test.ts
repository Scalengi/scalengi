/**
 * Access per inventory: open to every reader until restricted, then
 * visible only to owners, admins and the members or roles it is shared with.
 * Row-level security applies it to lists, objects, relations and diagram links.
 */
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  type IdentitySession,
  inventoryAccessSchema,
  inventoryImportResultSchema,
  inventoryRepositorySchema,
  inventoriesSchema,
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
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  org = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Accès inventaire",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Accès étranger",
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
  // The member may read, edit and configure inventories in general; per-inventory
  // access then decides what they see and write.
  const editor = (
    await request(owner, "/access-roles", "POST", {
      name: "Inventaires",
      permissions: [
        "process.read",
        "process.edit",
        "inventory.read",
        "inventory.browse",
        "inventory.edit",
        "inventory.configure",
        // Types and the repository import are the metamodel's.
        "metamodel.manage",
      ],
    })
  ).json().id as string;
  expect(
    (
      await request(owner, `/members/${member.user.id}`, "PUT", {
        role: "member",
        accessRoleId: editor,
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
    "inventory_permissions",
    "access_role_permissions",
    "inventory_list_views",
    "saved_reports",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
    "audit_events",
    "processes",
    "catalog_permissions",
    "categories",
    "catalogs",
    "role_members",
    "business_roles",
    "memberships",
    "access_roles",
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
const names = async (user = member) =>
  inventoriesSchema
    .parse((await request(user, "/inventories")).json())
    .inventories.map((item) => item.name)
    .sort();
const access = async (user = owner) => {
  const response = await request(user, `/inventories/${inventory}/access`);
  expect(response.statusCode, response.body).toBe(200);
  return inventoryAccessSchema.parse(response.json());
};
const saveCrm = (user: IdentitySession, version: number, cost: number) =>
  request(user, `/inventories/${inventory}/objects/${objects[0]}`, "PUT", {
    values: { title: "CRM", cost, critical: true, owner: people[0] },
    expectedVersion: version,
  });
const share = (permission: "view" | "edit", target = inventory) =>
  request(owner, `/inventories/${target}/permissions`, "POST", {
    userId: member.user.id,
    roleId: null,
    permission,
  });
const restrict = (restricted: boolean, target = inventory, user = owner) =>
  request(user, `/inventories/${target}/access`, "PUT", { restricted });

it("keeps an inventory open to every reader until it is restricted", async () => {
  expect(await names()).toEqual(["Applications", "Responsables"]);
  const open = await access();
  expect(open.restricted).toBe(false);
  expect(open.manageable).toBe(true);
  expect(open.directory.members.length).toBeGreaterThanOrEqual(2);
});

it("hides a restricted inventory everywhere from members it is not shared with", async () => {
  const restricted = await restrict(true);
  expect(restricted.statusCode, restricted.body).toBe(200);
  expect(await names(owner)).toEqual(["Applications", "Responsables"]);
  expect(await names()).toEqual(["Responsables"]);
  for (const path of [
    `/inventories/${inventory}/objects`,
    `/inventories/${inventory}/objects/${objects[0]}`,
    `/inventories/${inventory}/access`,
  ])
    expect((await request(member, path)).statusCode, path).toBe(404);
  expect(
    (
      await request(
        member,
        `/inventories/${inventory}/objects/query`,
        "POST",
        {},
      )
    ).statusCode,
  ).toBe(404);
  // The export leaves it out.
  // A refused or incomplete export must fail this proof, not skip it.
  const response = await request(member, "/inventory/export");
  expect(response.statusCode, response.body).toBe(200);
  const exported = inventoryRepositorySchema.parse(response.json());
  expect(exported.inventories.map((item) => item.id)).toEqual([owners]);
  expect(exported.items.map((item) => item.inventoryId)).not.toContain(
    inventory,
  );
  for (const object of objects) expect(response.body).not.toContain(object);
  expect(exported.items.map((item) => item.id).sort()).toEqual(
    [...people].sort(),
  );
  // Writing is refused as if it did not exist.
  expect((await saveCrm(member, 1, 1)).statusCode).toBe(404);
});

it("shares a restricted inventory read-only or with editing", async () => {
  expect((await share("view")).statusCode).toBe(200);
  expect(await names()).toEqual(["Applications", "Responsables"]);
  const shared = await access();
  expect(shared.restricted).toBe(true);
  expect(shared.permissions).toEqual([
    expect.objectContaining({
      userId: member.user.id,
      permission: "view",
      label: "member",
    }),
  ]);
  const page = await request(member, `/inventories/${inventory}/objects`);
  expect(page.statusCode).toBe(200);
  expect(page.json().inventory.access).toBe("view");
  expect((await saveCrm(member, 1, 10)).statusCode).toBe(403);
  expect((await share("edit")).statusCode).toBe(200);
  const saved = await saveCrm(member, 1, 10);
  expect(saved.statusCode, saved.body).toBe(200);
  // Removing the share hides it again.
  const id = (await access()).permissions[0]!.id;
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/permissions/${id}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  expect(await names()).toEqual(["Responsables"]);
});

it("keeps relations to objects of an inventory the editor cannot see", async () => {
  // Applications is shared for editing; the people it points at are restricted to admins.
  expect((await share("edit")).statusCode).toBe(200);
  expect((await restrict(true, owners)).statusCode).toBe(200);
  expect(await names()).toEqual(["Applications"]);
  const page = (
    await request(member, `/inventories/${inventory}/objects`)
  ).json();
  // Titles of hidden people are not sent, nor their identifiers.
  expect(Object.values(page.titles)).not.toContain("Personne 0");
  expect(JSON.stringify(page.items)).not.toContain(people[0]);
  const current = page.items.find(
    (item: { id: string }) => item.id === objects[0],
  );
  expect(current.values.owner).toBeUndefined();
  const detail = (
    await request(member, `/inventories/${inventory}/objects/${objects[0]}`)
  ).json();
  expect(JSON.stringify(detail)).not.toContain(people[0]);
  const exported = await request(member, "/inventory/export");
  expect(exported.statusCode, exported.body).toBe(200);
  expect(exported.body).not.toContain(people[0]);
  // The relation itself is hidden: its key is unknown to this editor, value or not.
  expect((await saveCrm(member, current.version, 20)).statusCode).toBe(400);
  const saved = await request(
    member,
    `/inventories/${inventory}/objects/${objects[0]}`,
    "PUT",
    {
      values: { title: "CRM", cost: 20, critical: true },
      expectedVersion: current.version,
    },
  );
  expect(saved.statusCode, saved.body).toBe(200);
  // Saving without the hidden relation keeps it as stored.
  const again = await request(
    member,
    `/inventories/${inventory}/objects/${objects[0]}`,
    "PUT",
    {
      values: { title: "CRM", cost: 21, critical: true },
      expectedVersion: saved.json().version,
    },
  );
  expect(again.statusCode, again.body).toBe(200);
  expect(
    (
      await request(owner, `/inventories/${inventory}/objects/${objects[0]}`)
    ).json().values.owner,
  ).toBe(people[0]);
  // A new reference to a hidden object cannot be made.
  expect(
    (
      await request(
        member,
        `/inventories/${inventory}/objects/${objects[2]}`,
        "PUT",
        {
          values: {
            title: "Wiki",
            cost: 20,
            critical: false,
            owner: people[1],
          },
          expectedVersion: 1,
        },
      )
    ).statusCode,
  ).toBe(400);
  expect((await restrict(false, owners)).statusCode).toBe(200);
});

it("refuses to lock out a non-admin manager and keeps tenants apart", async () => {
  // Open again, then the member tries to restrict without an editing share of their own.
  for (const item of (await access()).permissions)
    await request(
      owner,
      `/inventories/${inventory}/permissions/${item.id}`,
      "DELETE",
    );
  expect((await restrict(false)).statusCode).toBe(200);
  const locked = await restrict(true, inventory, member);
  expect(locked.statusCode, locked.body).toBe(409);
  expect(locked.json().error).toBe("INVENTORY_ACCESS_LOCKOUT");
  expect(
    (
      await request(
        outsider,
        `/inventories/${inventory}/access`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  expect((await restrict(false, inventory, outsider)).statusCode).toBe(403);
});

it("offers only visible inventories when an element links to an object", async () => {
  const catalog = (
    await request(owner, "/catalogs", "POST", { name: "Liens inventaire" })
  ).json().id as string;
  const process = (
    await request(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Schéma lié",
      status: "active",
    })
  ).json().id as string;
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: member.user.id,
        roleId: null,
        permission: "manage",
      })
    ).statusCode,
  ).toBe(200);
  const scopes = async () => {
    const response = await request(
      member,
      `/processes/${process}/link-scopes?targetType=inventory`,
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json().scopes.map((scope: { id: string }) => scope.id);
  };
  const targets = async () =>
    (
      await request(
        member,
        `/processes/${process}/link-targets?targetType=inventory&search=`,
      )
    ).json().total as number;
  expect(await scopes()).toContain(inventory);
  const before = await targets();
  expect((await restrict(true)).statusCode).toBe(200);
  expect(await scopes()).not.toContain(inventory);
  expect(await targets()).toBe(before - 4);
});

it("imports objects only into inventories the member may edit", async () => {
  expect((await restrict(true)).statusCode).toBe(200);
  for (const item of (await access()).permissions)
    await request(
      owner,
      `/inventories/${inventory}/permissions/${item.id}`,
      "DELETE",
    );
  const stamp = new Date().toISOString();
  const imported = randomUUID();
  const importInto = () =>
    request(member, "/inventory/import", "POST", {
      mode: "merge",
      repository: {
        schemaVersion: 1,
        id: org,
        name: "Import",
        createdAt: stamp,
        updatedAt: stamp,
        inventories: [],
        items: [
          {
            id: imported,
            inventoryId: inventory,
            values: { title: "Injection" },
            createdAt: stamp,
            updatedAt: stamp,
          },
        ],
      },
    });
  const stored = async () =>
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM inventory_objects WHERE org_id=$1 AND id=$2",
        [org, imported],
      )
    ).rows[0].n as number;
  expect((await share("view")).statusCode).toBe(200);
  const refused = await importInto();
  expect(refused.statusCode, refused.body).toBe(403);
  expect(await stored()).toBe(0);
  expect((await share("edit")).statusCode).toBe(200);
  const accepted = await importInto();
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect(inventoryImportResultSchema.parse(accepted.json())).toEqual({
    inventories: 0,
    objects: 1,
  });
  expect(await stored()).toBe(1);
});

it("closes inventory access routes when the Inventory module is off", async () => {
  // Found by the module/tag check: these four routes were not gated.
  const toggle = (enabled: boolean) =>
    request(owner, "/organization/modules", "PUT", {
      module: "inventory",
      enabled,
    });
  expect((await toggle(false)).statusCode).toBe(200);
  try {
    for (const [path, method, body] of [
      [`/inventories/${inventory}/access`, "GET", undefined],
      [`/inventories/${inventory}/access`, "PUT", { restricted: false }],
      [
        `/inventories/${inventory}/permissions`,
        "POST",
        { userId: member.user.id, roleId: null, permission: "view" },
      ],
      [
        `/inventories/${inventory}/permissions/${randomUUID()}`,
        "DELETE",
        undefined,
      ],
    ] as const) {
      const response = await request(owner, path, method, body);
      expect(response.statusCode, `${method} ${path}`).toBe(403);
      expect(response.json().error).toBe("MODULE_DISABLED");
    }
  } finally {
    expect((await toggle(true)).statusCode).toBe(200);
  }
});

it("opens a links only inventory to administrators alone", async () => {
  const mode = (user: IdentitySession, body: object) =>
    request(user, `/inventories/${owners}/access`, "PUT", body);
  // The member configures inventories, but only administrators choose this mode.
  const refused = await mode(member, { restricted: false, linksOnly: true });
  expect(refused.statusCode, refused.body).toBe(403);
  expect(refused.json().error).toBe("ADMIN_ROLE_REQUIRED");
  expect(
    (await mode(owner, { restricted: true, linksOnly: true })).statusCode,
  ).toBe(400);
  const saved = await mode(owner, { restricted: false, linksOnly: true });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toMatchObject({
    restricted: false,
    linksOnly: true,
    administrator: true,
  });
  // The definition still describes linked objects, and says the list is closed.
  const seen = inventoriesSchema
    .parse((await request(member, "/inventories")).json())
    .inventories.find((item) => item.id === owners)!;
  expect(seen).toMatchObject({ linksOnly: true, editable: false });
  const root = `/inventories/${owners}`;
  const person = `${root}/objects/${people[0]}`;
  for (const [path, method, body] of [
    [`${root}/objects`, "GET", undefined],
    [`${root}/objects/query`, "POST", {}],
    [`${root}/list-views`, "GET", undefined],
    [
      `${root}/objects/bulk`,
      "POST",
      { items: [{ id: people[0], expectedVersion: 1 }], delete: true },
    ],
    [person, "PUT", { values: { title: "X" }, expectedVersion: 1 }],
    [person, "DELETE", { expectedVersion: 1 }],
  ] as const) {
    const response = await request(member, path, method, body);
    expect(response.statusCode, `${method} ${path}`).toBe(404);
  }
  // One object stays readable from a link; a relation still shows its name.
  expect((await request(member, person)).json().values.title).toBe(
    "Personne 0",
  );
  const page = (
    await request(member, `/inventories/${inventory}/objects`)
  ).json();
  expect(Object.values(page.titles)).toContain("Personne 0");
  // The export leaves the inventory and the references to it out.
  const exported = await request(member, "/inventory/export");
  expect(exported.statusCode, exported.body).toBe(200);
  expect(
    inventoryRepositorySchema
      .parse(exported.json())
      .inventories.map((item) => item.id),
  ).toEqual([inventory]);
  for (const id of people) expect(exported.body).not.toContain(id);
  expect((await request(owner, "/inventory/export")).body).toContain(people[0]);
  expect((await request(owner, `${root}/objects`)).statusCode).toBe(200);
  // An import does not write where the list is closed, even with the right to import.
  const file = {
    ...exported.json(),
    layers: [],
    inventories: [],
    items: [
      {
        id: randomUUID(),
        inventoryId: owners,
        values: { title: "Importé" },
        createdAt: "2026-12-23T10:00:00Z",
        updatedAt: "2026-12-23T10:00:00Z",
      },
    ],
  };
  const imported = await request(member, "/inventory/import", "POST", {
    mode: "merge",
    repository: file,
  });
  expect(imported.statusCode, imported.body).toBe(403);
  // Leaving the mode is for administrators too; a client that does not know it keeps it.
  expect(
    (await mode(member, { restricted: false, linksOnly: false })).statusCode,
  ).toBe(403);
  expect((await mode(owner, { restricted: false })).json().linksOnly).toBe(
    true,
  );
  const events = await admin.query(
    "SELECT details FROM audit_events WHERE org_id=$1 AND action='inventory.access.saved' AND details->>'linksOnlyAfter'='true'",
    [org],
  );
  expect(events.rows).toHaveLength(1);
  expect(
    (await mode(owner, { restricted: false, linksOnly: false })).statusCode,
  ).toBe(200);
  expect((await request(member, `${root}/objects`)).statusCode).toBe(200);
});
