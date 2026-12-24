// Who writes the objects of an inventory, synchronization
// for odata.manage only, conversions that would lose values, the
// same 404 for a hidden inventory whatever the role and the permissions a role
// needs to use the ones it holds.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  type IdentitySession,
  inventoriesSchema,
  inventoryConversionCheckSchema,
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
const users = ["owner", "contributor", "reader"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `invr-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C4 ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, contributor, reader] = [users[0]!, users[1]!, users[2]!];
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
let org: string;
const inventory = randomUUID();
const objects = [randomUUID(), randomUUID(), randomUUID()];
const code = {
  id: randomUUID(),
  key: "code",
  label: "Code",
  type: "text",
  required: false,
};
const definition = {
  id: inventory,
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes: [
    {
      id: randomUUID(),
      key: "title",
      label: "Nom",
      type: "text",
      required: true,
    },
    code,
  ],
};
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const ok = async (
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) => {
  const response = await request(user, path, method, body);
  expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(200);
  return response.json();
};
const editable = async (user: IdentitySession) =>
  inventoriesSchema
    .parse(await ok(user, "/inventories"))
    .inventories.find((item) => item.id === inventory)?.editable;
const saveFirst = async (user: IdentitySession, title: string) => {
  const current = (await ok(
    owner,
    `/inventories/${inventory}/objects/${objects[0]}`,
  )) as {
    version: number;
  };
  return request(
    user,
    `/inventories/${inventory}/objects/${objects[0]}`,
    "PUT",
    {
      values: { title, code: "12" },
      expectedVersion: current.version,
    },
  );
};
let viewer: string;
beforeAll(async () => {
  await database.ready();
  for (const user of users) await ok(user, "/workspace");
  org = (
    await ok(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Inventory rights",
    })
  ).id;
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  viewer = roles.find((role) => role.systemKey === "viewer")!.id;
  // The contributor edits the processes and reads the inventories, no more.
  const contributing = (
    await ok(owner, "/access-roles", "POST", {
      name: "Contribution",
      permissions: [
        "process.read",
        "process.edit",
        "inventory.read",
        "inventory.browse",
      ],
    })
  ).id as string;
  for (const [user, accessRoleId] of [
    [contributor, contributing],
    [reader, viewer],
  ] as const)
    await ok(owner, "/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId,
    });
  await ok(owner, `/inventories/${inventory}`, "PUT", {
    definition,
    expectedVersion: null,
  });
  for (const [index, value] of ["12", "ABC", "4,5"].entries())
    await ok(
      owner,
      `/inventories/${inventory}/objects/${objects[index]}`,
      "PUT",
      {
        values: { title: `Objet ${index}`, code: value },
        expectedVersion: null,
      },
    );
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "inventory_permissions",
    "access_role_permissions",
    "inventory_objects",
    "inventory_definitions",
    "audit_events",
    "memberships",
    "access_roles",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
      [org],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("lets an edit share write a restricted inventory, within the role's ceiling", async () => {
  // Open inventory: the role decides, and neither may write.
  expect(await editable(contributor)).toBe(false);
  expect((await saveFirst(contributor, "Ouvert")).statusCode).toBe(403);
  expect(await editable(owner)).toBe(true);
  // Restricted and shared for editing: the contributor writes, the reader does not.
  await ok(owner, `/inventories/${inventory}/access`, "PUT", {
    restricted: true,
  });
  for (const user of [contributor, reader])
    await ok(owner, `/inventories/${inventory}/permissions`, "POST", {
      userId: user.user.id,
      roleId: null,
      permission: "edit",
    });
  expect(await editable(contributor)).toBe(true);
  const saved = await saveFirst(contributor, "Partagé");
  expect(saved.statusCode, saved.body).toBe(200);
  expect(await editable(reader)).toBe(false);
  expect((await saveFirst(reader, "Lecteur")).statusCode).toBe(403);
  // Bulk changes follow the same rule.
  const version = (
    (await ok(owner, `/inventories/${inventory}/objects/${objects[1]}`)) as {
      version: number;
    }
  ).version;
  const bulk = await request(
    reader,
    `/inventories/${inventory}/objects/bulk`,
    "POST",
    {
      items: [{ id: objects[1], expectedVersion: version }],
      set: { code: "Lecteur" },
    },
  );
  expect(bulk.statusCode, bulk.body).toBe(403);
});

it("answers 404 for a hidden inventory whatever the role", async () => {
  // Restricted and not shared with the reader any more.
  const shares = (await ok(owner, `/inventories/${inventory}/access`)) as {
    permissions: { id: string; userId: string | null }[];
  };
  for (const share of shares.permissions.filter(
    (p) => p.userId === reader.user.id,
  ))
    await ok(
      owner,
      `/inventories/${inventory}/permissions/${share.id}`,
      "DELETE",
    );
  const missing = randomUUID();
  for (const target of [inventory, missing]) {
    const sync = await request(
      reader,
      `/inventories/${target}/source/sync`,
      "POST",
      {},
    );
    expect(sync.statusCode, sync.body).toBe(404);
    const write = await request(
      reader,
      `/inventories/${target}/objects/${randomUUID()}`,
      "PUT",
      { values: { title: "X" }, expectedVersion: null },
    );
    expect(write.statusCode, write.body).toBe(404);
  }
  // Visible again: the role answers.
  await ok(owner, `/inventories/${inventory}/access`, "PUT", {
    restricted: false,
  });
  const sync = await request(
    reader,
    `/inventories/${inventory}/source/sync`,
    "POST",
    {},
  );
  expect(sync.statusCode).toBe(403);
  expect(sync.json().error).toBe("FORBIDDEN");
});

it("refuses a type change that would lose values and names the objects", async () => {
  const current = inventoriesSchema
    .parse(await ok(owner, "/inventories"))
    .inventories.find((item) => item.id === inventory)!;
  const changed = {
    definition: {
      ...definition,
      attributes: [definition.attributes[0], { ...code, type: "number" }],
    },
    expectedVersion: current.version,
  };
  const refused = await request(
    owner,
    `/inventories/${inventory}`,
    "PUT",
    changed,
  );
  expect(refused.statusCode).toBe(400);
  expect(refused.json().error).toBe("INVENTORY_VALUE_CONVERSION");
  const check = inventoryConversionCheckSchema.parse(
    await ok(
      owner,
      `/inventories/${inventory}/conversion-check`,
      "POST",
      changed,
    ),
  );
  expect(check.blockers).toHaveLength(1);
  const [blocker] = check.blockers;
  expect(blocker).toMatchObject({ attributeId: code.id, attribute: "Code" });
  expect(blocker!.objects.map((o) => o.name)).toContain("Objet 1");
  expect(blocker!.objects.map((o) => o.name)).not.toContain("Partagé");
  // Only the metamodel managers ask.
  expect(
    (
      await request(
        reader,
        `/inventories/${inventory}/conversion-check`,
        "POST",
        changed,
      )
    ).statusCode,
  ).toBe(403);
});

it("converts a text only when its meaning is kept, and changes nothing otherwise", async () => {
  const id = randomUUID();
  const value = { ...code, id: randomUUID(), key: "value", label: "Valeur" };
  const title = { ...definition.attributes[0]!, id: randomUUID() };
  const typed = (type: string) => ({
    ...definition,
    id,
    name: "Conversions",
    attributes: [title, { ...value, type }],
  });
  const path = `/inventories/${id}`;
  let version: number | null = null;
  const change = async (type: string, method: "PUT" | "POST") =>
    request(
      owner,
      method === "PUT" ? path : `${path}/conversion-check`,
      method,
      { definition: typed(type), expectedVersion: version },
    );
  const refresh = async () => {
    version = inventoriesSchema
      .parse(await ok(owner, "/inventories"))
      .inventories.find((item) => item.id === id)!.version;
  };
  const write = async (object: string, name: string, text: string) => {
    const stored = await request(owner, `${path}/objects/${object}`);
    return ok(owner, `${path}/objects/${object}`, "PUT", {
      values: { title: name, value: text },
      expectedVersion: stored.statusCode === 200 ? stored.json().version : null,
    });
  };
  const read = async (object: string) => ok(owner, `${path}/objects/${object}`);

  expect((await change("text", "PUT")).statusCode).toBe(200);
  await refresh();
  const [clear, doubtful] = [randomUUID(), randomUUID()];

  // Each of these was saved as another value, without a word.
  for (const [type, good, texts] of [
    [
      "number",
      "12000",
      ["12,000", "1,234", "12.000", "00042", "1e3", "90071992547409931"],
    ],
    ["date", "2026-04-03", ["03/04/2026", "12/11/2026"]],
  ] as const) {
    await write(clear, "Clair", good);
    for (const text of texts) {
      await write(doubtful, "Douteux", text);
      const before = [await read(clear), await read(doubtful)];
      const check = inventoryConversionCheckSchema.parse(
        (await change(type, "POST")).json(),
      );
      expect(check.blockers, text).toEqual([
        {
          attributeId: value.id,
          attribute: "Valeur",
          objects: [{ id: doubtful, name: "Douteux" }],
          count: 1,
        },
      ]);
      const refused = await change(type, "PUT");
      expect(refused.statusCode, text).toBe(400);
      expect(refused.json().error).toBe("INVENTORY_VALUE_CONVERSION");
      // Neither the object to fix nor the one that converts has moved.
      expect([await read(clear), await read(doubtful)]).toEqual(before);
    }
  }

  // Usual values still convert, and the way back to a text keeps them.
  for (const [type, first, second, converted, back] of [
    ["number", "12000", "12,5", [12000, 12.5], ["12000", "12.5"]],
    [
      "date",
      "2026-04-03",
      "25/12/2026",
      ["2026-04-03", "2026-12-25"],
      ["2026-04-03", "2026-12-25"],
    ],
    ["boolean", "Oui", "no", [true, false], ["true", "false"]],
  ] as const) {
    await write(clear, "Clair", first);
    await write(doubtful, "Douteux", second);
    for (const [target, expected] of [
      [type, converted],
      ["text", back],
    ] as const) {
      const saved = await change(target, "PUT");
      expect(saved.statusCode, saved.body).toBe(200);
      await refresh();
      expect([
        (await read(clear)).values.value,
        (await read(doubtful)).values.value,
      ]).toEqual(expected);
    }
  }
  // A text the numbers refuse stays free to be a long text.
  await write(doubtful, "Douteux", "00042");
  expect((await change("long_text", "PUT")).statusCode).toBe(200);
  expect((await read(doubtful)).values.value).toBe("00042");
}, 30000);

it("adds the reading a role needs to the permissions it holds", async () => {
  const saved = async (name: string, permissions: string[]) => {
    const { id } = await ok(owner, "/access-roles", "POST", {
      name,
      permissions,
    });
    const roles = (await ok(owner, "/access-roles")).roles as {
      id: string;
      permissions: string[];
    }[];
    return roles.find((role) => role.id === id)!;
  };
  const created = await saved("Édition seule", ["inventory.edit"]);
  expect(created.permissions).toEqual(
    expect.arrayContaining([
      "inventory.edit",
      "inventory.read",
      "inventory.browse",
    ]),
  );
  const sync = await saved("Flux", ["odata.manage"]);
  expect(sync.permissions).toEqual(
    expect.arrayContaining([
      "odata.manage",
      "inventory.read",
      "inventory.browse",
    ]),
  );
});
