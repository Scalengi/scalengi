// Rights shown as they apply and OData finishes. The access role
// cap of a grant, the badge of a category right, an owner without access, a refusal
// before the body is read, no catalogue count without process.read, the page size a
// feed client asks for, and OData-shaped limits.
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
const names = ["owner", "reader", "contributor", "outsider", "paul"] as const;
const users = names.map((name) => ({
  user: {
    id: randomUUID(),
    email: `feeds-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C6a ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, reader, contributor, outsider, paul] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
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
      instanceAdmin: (session) => session.user.id === owner.user.id,
    },
  },
);
const organizations: string[] = [];
let organization = "";
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org = organization,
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
async function ok(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) {
  const response = await request(user, path, method, body);
  expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(200);
  return response.json();
}
let catalog = "";
let category = "";
let viewer = "";
let memberRole = "";
let tools = "";
beforeAll(async () => {
  await database.ready();
  for (const user of users) await ok(user, "/workspace");
  organization = (
    await ok(owner, "/organizations", "POST", {
      name: "Rights and feeds",
      metamodel: "empty",
    })
  ).id;
  organizations.push(organization);
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  viewer = roles.find((r) => r.systemKey === "viewer")!.id;
  memberRole = roles.find((r) => r.systemKey === "member")!.id;
  // An access role without process.read, as an inventory administrator.
  tools = (
    await ok(owner, "/access-roles", "POST", {
      name: "Outils",
      permissions: ["members.manage"],
    })
  ).id;
  for (const [user, accessRoleId] of [
    [reader, viewer],
    [contributor, memberRole],
    [outsider, tools],
    [paul, memberRole],
  ] as const)
    await ok(owner, "/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId,
    });
  catalog = (await ok(owner, "/catalogs", "POST", { name: "Processus" })).id;
  category = (
    await ok(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Achats",
    })
  ).id;
  await ok(owner, `/catalogs/${catalog}/categories`, "POST", {
    name: "Ventes",
  });
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.end();
});

it("gives the access role cap of each member to the rights screen", async () => {
  const directory = (await ok(owner, `/catalogs/${catalog}/subjects`))
    .members as { id: string; ceiling: string[] }[];
  const of = (u: IdentitySession) =>
    directory.find((m) => m.id === u.user.id)!.ceiling;
  expect(of(reader)).toEqual(["process.read"]);
  expect(of(contributor)).toEqual(
    expect.arrayContaining([
      "process.read",
      "process.edit",
      "catalog.create_process",
    ]),
  );
  expect(of(outsider)).toEqual([]);
  expect(of(owner)).toContain("catalog.configure");
});

it("shows the highest category right on the catalogue badge", async () => {
  await ok(owner, `/catalogs/${catalog}/category-permissions`, "POST", {
    categoryId: category,
    userId: contributor.user.id,
    roleId: null,
    permission: "edit",
  });
  await ok(owner, `/catalogs/${catalog}/category-permissions`, "POST", {
    categoryId: category,
    userId: reader.user.id,
    roleId: null,
    permission: "edit",
  });
  const seen = async (u: IdentitySession) =>
    (
      (await ok(u, "/catalogs/search?page=1&limit=20")).catalogs as {
        id: string;
        permission: string;
        categoryLevel: string | null;
        creatableCategoryIds: string[];
      }[]
    ).find((c) => c.id === catalog)!;
  expect(await seen(contributor)).toMatchObject({
    permission: "view",
    categoryLevel: "edit",
    creatableCategoryIds: [category],
  });
  // A reader with "edit" stays a reader: the role caps the badge too.
  expect(await seen(reader)).toMatchObject({
    permission: "view",
    categoryLevel: null,
  });
});

it("tells who shares a diagram that its owner no longer reads it", async () => {
  await ok(owner, `/catalogs/${catalog}/permissions`, "POST", {
    userId: paul.user.id,
    roleId: null,
    permission: "create_process",
  });
  const entry = (
    await ok(paul, `/catalogs/${catalog}/processes`, "POST", {
      name: "Commander",
      categoryId: category,
    })
  ).id;
  let sharing = await ok(owner, `/processes/${entry}/permissions`);
  expect(sharing.owner).toMatchObject({
    id: paul.user.id,
    label: "C6a paul",
    canRead: true,
  });
  const grant = (await ok(owner, `/catalogs/${catalog}`)).permissions.find(
    (p: { userId: string | null }) => p.userId === paul.user.id,
  ).id;
  await ok(owner, `/catalogs/${catalog}/permissions/${grant}`, "DELETE");
  sharing = await ok(owner, `/processes/${entry}/permissions`);
  expect(sharing.owner).toMatchObject({ id: paul.user.id, canRead: false });
});

it("refuses before reading the body", async () => {
  for (const [path, method] of [
    [`/catalogs/${catalog}`, "PUT"],
    ["/organization/branding", "PUT"],
    ["/organization/modeling-guidance", "PUT"],
    ["/organization/responsibility-mode", "PUT"],
    ["/organization", "PUT"],
  ] as const) {
    const response = await request(reader, path, method, {});
    expect(response.statusCode, `${method} ${path}`).toBe(403);
  }
  // The manager still gets 400 for the same incomplete body.
  expect(
    (await request(owner, `/catalogs/${catalog}`, "PUT", {})).statusCode,
  ).toBe(400);
});

it("counts no catalogue for a role that cannot read processes", async () => {
  const page = await ok(outsider, "/catalogs/search?page=1&limit=20");
  expect(page).toMatchObject({ catalogs: [], total: 0 });
  expect((await ok(reader, "/catalogs/search?page=1&limit=20")).total).toBe(1);
});

it("follows the page size a feed client prefers, in OData shape", async () => {
  for (let i = 0; i < 12; i++)
    await ok(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: `Entrée ${i}`,
      categoryId: category,
    });
  const token = (
    await ok(owner, "/odata/tokens", "POST", { name: "BI", expiresInDays: 30 })
  ).token as string;
  const response = await fetch(`${app.base}/odata/v1/Diagrams`, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
      prefer: "odata.maxpagesize=5",
    },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("preference-applied")).toBe(
    "odata.maxpagesize=5",
  );
  const body = (await response.json()) as {
    value: unknown[];
    "@odata.nextLink"?: string;
  };
  expect(body.value).toHaveLength(5);
  expect(body["@odata.nextLink"]).toContain("$skiptoken=5");
  const plain = await fetch(`${app.base}/odata/v1/Diagrams`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
  });
  expect(plain.headers.get("preference-applied")).toBeNull();
  expect(((await plain.json()) as { value: unknown[] }).value.length).toBe(13);
});

it("lets a category contributor import into their category", async () => {
  const template = (
    await ok(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Gabarit",
      categoryId: category,
    })
  ).id;
  const { document } = await ok(owner, `/processes/${template}/document`);
  const imported = (
    await ok(contributor, `/catalogs/${catalog}/processes/import`, "POST", {
      requestId: randomUUID(),
      name: "Importé dans Achats",
      document: { ...document, id: randomUUID() },
      categoryId: category,
    })
  ).id;
  const record = await ok(owner, `/processes/${imported}/context`);
  expect(record.process ?? record).toMatchObject({ categoryId: category });
  // Without a category, the catalogue level is still needed.
  expect(
    (
      await request(
        contributor,
        `/catalogs/${catalog}/processes/import`,
        "POST",
        {
          requestId: randomUUID(),
          name: "Sans catégorie",
          document: { ...document, id: randomUUID() },
        },
      )
    ).statusCode,
  ).toBe(403);
});
