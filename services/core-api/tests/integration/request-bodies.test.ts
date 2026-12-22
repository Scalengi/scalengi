// A large request body costs memory only for a caller admitted to the
// route. Membership and the role ceiling come before the body is read; its number of
// values is bounded before it is decoded. The OData $filter
// is bounded before its recursive parser can overflow the stack.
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
const users = ["owner", "outsider", "reader", "neighbour"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const owner = users[0]!,
  outsider = users[1]!,
  reader = users[2]!,
  neighbour = users[3]!;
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
let catalog = "";
let diagram = "";
let elsewhere = "";

function post(
  user: IdentitySession,
  path: string,
  payload: string,
  org = organization,
) {
  return app.inject({
    url: "/api/v1" + path,
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    payload,
  });
}

beforeAll(async () => {
  await database.ready();
  for (const user of users) {
    const response = await app.inject({
      url: "/api/v1/workspace",
      method: "GET",
      headers: { cookie: `scalengi_session=${user.user.id}`, origin },
    });
    expect(response.statusCode).toBe(200);
  }
  organization = (
    await post(
      owner,
      "/organizations",
      JSON.stringify({ metamodel: "empty", name: "Corps" }),
      "",
    )
  ).json().id;
  catalog = (
    await post(owner, "/catalogs", JSON.stringify({ name: "Carte" }))
  ).json().id;
  diagram = (
    await post(
      owner,
      `/catalogs/${catalog}/processes`,
      JSON.stringify({ name: "Schéma" }),
    )
  ).json().id;
  // Administrator of an organization of their own, and nothing in the first one.
  elsewhere = (
    await post(
      neighbour,
      "/organizations",
      JSON.stringify({ metamodel: "empty", name: "Voisins" }),
      "",
    )
  ).json().id;
  // A member with the Reader access role: no catalog.import.
  await admin.query(
    "INSERT INTO memberships(org_id,user_id,role,access_role_id) SELECT $1,$2,'member',id FROM access_roles WHERE org_id=$1 AND system_key='reader'",
    [organization, reader.user.id],
  );
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.end();
});

// Not even JSON: a refusal decided before reading proves the body was never decoded.
const junk = "x".repeat(1_000_000);

it("refuses a large body from someone outside the organization before reading it", async () => {
  const response = await post(
    outsider,
    `/catalogs/${catalog}/hierarchy/import`,
    junk,
  );
  expect(response.statusCode).toBe(403);
  expect(response.json().error).toBe("FORBIDDEN");
});

it("refuses a large body to a member without the route's permission before reading it", async () => {
  const response = await post(
    reader,
    `/catalogs/${catalog}/hierarchy/import`,
    junk,
  );
  expect(response.statusCode).toBe(403);
  expect(response.json().error).toBe("FORBIDDEN");
});

it("refuses a large body holding too many values before decoding it", async () => {
  const rows = `{"a":1,"b":"x"},`.repeat(200_000);
  const response = await post(
    owner,
    `/catalogs/${catalog}/hierarchy/import`,
    `{"rows":[${rows}{}]}`,
  );
  expect(response.statusCode).toBe(413);
});

it("keeps small bodies on the usual path", async () => {
  const response = await post(
    owner,
    `/catalogs/${catalog}/hierarchy/import`,
    "{}",
  );
  expect(response.statusCode).toBe(400);
});

// A diagram's record has no role ceiling. Any active member of any
// organization reached it, and 199,000 one-key objects (1.6 MB) took 200 MB each.
const record = `[${'{"a":0},'.repeat(199_000)}{}]`;

it("refuses a large record from a reader of the diagram before reading it", async () => {
  const response = await post(
    reader,
    `/processes/${diagram}/document/transactions`,
    junk,
  );
  expect(response.statusCode).toBe(403);
});

it("refuses a large record sent through another organization before reading it", async () => {
  for (const target of [diagram, randomUUID()]) {
    const response = await post(
      neighbour,
      `/processes/${target}/document/transactions`,
      junk,
      elsewhere,
    );
    expect([403, 404]).toContain(response.statusCode);
  }
});

it("refuses a record made of many small objects before decoding it", async () => {
  const response = await post(
    owner,
    `/processes/${diagram}/document/transactions`,
    record,
  );
  expect(response.statusCode).toBe(413);
});

// 2,000 parentheses in one GET with a feed token (a reader's in the
// proof) overflowed the stack and stopped the Core for every organization.
it("refuses a deeply nested OData filter and keeps serving", async () => {
  const created = await post(
    owner,
    "/odata/tokens",
    JSON.stringify({ name: "BI", expiresInDays: 30 }),
  );
  expect(created.statusCode).toBe(200);
  const secret = created.json().token as string;
  const read = (filter: string) =>
    fetch(
      `${app.base}/odata/v1/Diagrams?$filter=${encodeURIComponent(filter)}`,
      {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${secret}`,
        },
      },
    );
  const nested = (depth: number) =>
    `${"(".repeat(depth)}name eq 'a'${")".repeat(depth)}`;
  for (const depth of [33, 2_000]) {
    const response = await read(nested(depth));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("ODATA_INVALID_QUERY");
  }
  // Longer still, the HTTP server refuses the address before the feed reads it: 414, or
  // 431 when the whole request head is over its limit.
  expect([400, 414, 431]).toContain((await read(nested(100_000))).status);
  expect((await read("(((name eq 'Schéma')))")).status).toBe(200);
});
