// ADR 0039: finer administration permissions. Each administration key opens its
// own routes and nothing else, so that a light administrator can be built from them.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "light"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `admin-permissions-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, light] = users as [IdentitySession, IdentitySession];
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
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "";
let role = "";
let functionId = "";
const inventory = randomUUID();
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org: string | undefined = organization,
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
/** Gives the light administrator exactly these permissions (besides reading processes). */
async function grant(...permissions: string[]) {
  const response = await request(owner, `/access-roles/${role}`, "PUT", {
    name: "Administration légère",
    permissions: ["process.read", ...permissions],
  });
  expect(response.statusCode, response.body).toBe(200);
}
const definition = (name: string) => ({
  expectedVersion: null,
  definition: {
    id: inventory,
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
});
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request(user, "/workspace", "GET", undefined, undefined))
        .statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Administration fine" },
      undefined,
    )
  ).json().id;
  role = (
    await request(owner, "/access-roles", "POST", {
      name: "Administration légère",
      permissions: ["process.read"],
    })
  ).json().id;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: light.user.email,
        role: "member",
        accessRoleId: role,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  functionId = (
    await request(owner, "/roles", "POST", { name: "Pilote" })
  ).json().id;
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "audit_events",
    "inventory_definitions",
    "role_members",
    "business_roles",
    "memberships",
    "access_roles",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
      [organization],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("offers the finer administration permissions", async () => {
  const available = (await request(owner, "/access-roles")).json()
    .available as string[];
  expect(available).toEqual(
    expect.arrayContaining([
      "org.settings",
      "catalog.configure",
      "metamodel.manage",
      "odata.manage",
      "members.manage",
      "roles.manage",
      "functions.manage",
      "audit.read",
      "auth.manage",
      "updates.read",
    ]),
  );
});

it("lets a role with only audit.read read the audit log but not manage users", async () => {
  await grant("audit.read");
  const events = await request(light, "/audit-events?limit=20");
  expect(events.statusCode, events.body).toBe(200);
  expect(Array.isArray(events.json().events)).toBe(true);
  expect(
    (await request(light, "/audit-events/export", "POST", {})).statusCode,
  ).toBe(200);
  expect((await request(light, "/audit-retention")).statusCode).toBe(200);
  // Erasing old events is not reading them.
  expect(
    (await request(light, "/audit-retention", "PUT", { days: 30 })).statusCode,
  ).toBe(403);
  expect((await request(light, "/members")).statusCode).toBe(403);
  expect(
    (
      await request(light, "/members", "POST", {
        email: `nobody-${randomUUID()}@scalengi.invalid`,
        role: "member",
        roleIds: [],
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(light, "/access-roles", "POST", {
        name: "Escalade",
        permissions: ["process.read"],
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (await request(light, "/organization", "PUT", { name: "Renommée" }))
      .statusCode,
  ).toBe(403);
  await grant();
  expect((await request(light, "/audit-events?limit=20")).statusCode).toBe(403);
});

it("separates business functions from access roles", async () => {
  await grant("roles.manage");
  expect(
    (await request(light, "/roles", "POST", { name: "Refusée" })).statusCode,
  ).toBe(403);
  expect(
    (
      await request(light, `/roles/${functionId}`, "PUT", {
        name: "Renommée",
      })
    ).statusCode,
  ).toBe(403);
  await grant("functions.manage");
  const created = await request(light, "/roles", "POST", { name: "Qualité" });
  expect(created.statusCode, created.body).toBe(200);
  expect(
    (await request(light, `/roles/${created.json().id}`, "DELETE")).statusCode,
  ).toBe(200);
  // functions.manage opens neither the access roles nor the members.
  expect(
    (
      await request(light, "/access-roles", "POST", {
        name: "Escalade",
        permissions: ["process.read"],
      })
    ).statusCode,
  ).toBe(403);
  expect((await request(light, "/access-roles")).statusCode).toBe(403);
});

it("gives the metamodel its own permission, apart from inventory.configure", async () => {
  await grant("inventory.read", "inventory.configure");
  const refused = await request(
    light,
    `/inventories/${inventory}`,
    "PUT",
    definition("Applications"),
  );
  expect(refused.statusCode, refused.body).toBe(403);
  expect((await request(light, "/inventories")).json().canEdit).toBe(false);
  await grant("inventory.read", "metamodel.manage");
  expect((await request(light, "/inventories")).json().canEdit).toBe(true);
  const saved = await request(
    light,
    `/inventories/${inventory}`,
    "PUT",
    definition("Applications"),
  );
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await request(light, "/inventory/layers")).json().canEdit).toBe(true);
});

it("configures an inventory's OData source with odata.manage only", async () => {
  await grant("inventory.read", "inventory.edit", "metamodel.manage");
  const refused = await request(
    light,
    `/inventories/${inventory}/source`,
    "DELETE",
  );
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("FORBIDDEN");
  await grant("inventory.read", "odata.manage");
  const allowed = await request(
    light,
    `/inventories/${inventory}/source`,
    "DELETE",
  );
  expect(allowed.statusCode, allowed.body).not.toBe(403);
  // Personal feed tokens keep their rule: whoever reads processes manages their own.
  await grant();
  expect((await request(light, "/odata/tokens")).statusCode).toBe(200);
});
