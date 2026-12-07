// Read-only OData v4 feed of the process catalogue, read with feed tokens.
// Rights come before paging: a hidden diagram never counts and never shifts a page.
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
const users = ["owner", "reader", "outsider", "leaver"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, reader, outsider, leaver] = users as [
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
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "",
  foreign = "",
  processus = "",
  industrie = "";
const rows: Record<string, string> = {};
const diagrams: Record<string, string> = {};
const tokens: Record<string, string> = {};
async function request(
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
/** The feed, as a BI tool calls it: no cookie, no organization header. */
async function feed(
  path: string,
  token: string | null,
  scheme: "Bearer" | "Basic" = "Bearer",
) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (token)
    headers["authorization"] =
      scheme === "Bearer"
        ? `Bearer ${token}`
        : `Basic ${Buffer.from(`analyste@example.com:${token}`).toString("base64")}`;
  const response = await fetch(`${app.base}/odata/v1/${path}`, { headers });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    text,
    json: () => JSON.parse(text),
  };
}
type Diagram = {
  id: string;
  name: string;
  level: number;
  levelLabel: string | null;
  hierarchyNumber: string | null;
  parentId: string | null;
  catalogId: string;
  categoryId: string | null;
  status: string;
};
async function create(
  catalog: string,
  key: string,
  name: string,
  parent: string | null,
  category: string | null,
  status = "active",
) {
  const response = await request(
    owner,
    `/catalogs/${catalog}/processes`,
    "POST",
    {
      name,
      description: `Description ${name}`,
      categoryId: category,
      parentId: parent && diagrams[parent],
      status,
    },
  );
  expect(response.statusCode).toBe(200);
  diagrams[key] = response.json().id;
}
async function token(user: IdentitySession, org: string, name = "Power BI") {
  const response = await request(
    user,
    "/odata/tokens",
    "POST",
    { name, expiresInDays: 90 },
    org,
  );
  expect(response.statusCode).toBe(200);
  return response.json() as {
    token: string;
    record: { id: string; prefix: string };
  };
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request(user, "/workspace", "GET", undefined, "")).statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Flux OData" },
      "",
    )
  ).json().id;
  foreign = (
    await request(
      outsider,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Ailleurs" },
      "",
    )
  ).json().id;
  for (const member of [reader, leaver])
    await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
      organization,
      member.user.id,
    ]);
  processus = (
    await request(owner, "/catalogs", "POST", {
      name: "Processus métier",
      levelLabels: ["Catégorie", "Groupe de processus", "Processus"],
      showNumbering: true,
    })
  ).json().id;
  industrie = (
    await request(owner, "/catalogs", "POST", { name: "Industrie" })
  ).json().id;
  for (const [key, name] of [
    ["piloter", "Piloter"],
    ["realiser", "Réaliser"],
  ] as const) {
    const response = await request(
      owner,
      `/catalogs/${processus}/categories`,
      "POST",
      { name, description: "" },
    );
    expect(response.statusCode).toBe(200);
    rows[key] = response.json().id;
  }
  await create(
    processus,
    "pilot",
    "Piloter la performance",
    null,
    rows["piloter"]!,
  );
  await create(processus, "review", "Revue mensuelle", "pilot", null);
  await create(
    processus,
    "deliver",
    "Délivrer les produits",
    null,
    rows["realiser"]!,
  );
  await create(
    processus,
    "orders",
    "Gérer les commandes",
    "deliver",
    null,
    "draft",
  );
  await create(processus, "order", "Traiter une commande", "orders", null);
  await create(
    processus,
    "secret",
    "Projet confidentiel",
    null,
    rows["realiser"]!,
  );
  await create(industrie, "plant", "Usine", null, null);
  // The reader sees one branch only, through diagram grants.
  for (const key of ["deliver", "orders", "order"]) {
    const grant = await request(
      owner,
      `/processes/${diagrams[key]}/permissions`,
      "POST",
      { userId: reader.user.id, permission: "view" },
    );
    expect(grant.statusCode).toBe(200);
  }
  tokens["owner"] = (await token(owner, organization)).token;
  tokens["reader"] = (await token(reader, organization)).token;
  tokens["outsider"] = (await token(outsider, foreign)).token;
  tokens["leaver"] = (await token(leaver, organization)).token;
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  const orgs = [organization, foreign].filter(Boolean);
  await admin.query(
    "UPDATE processes SET parent_id=NULL WHERE org_id=ANY($1::uuid[])",
    [orgs],
  );
  for (const table of [
    "odata_feed_tokens",
    "audit_events",
    "process_permissions",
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
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = ANY($1::uuid[])`,
      [orgs],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("issues feed tokens once, lists them without the secret and audits creation", async () => {
  const created = await token(owner, organization, "Excel direction");
  expect(created.token).toMatch(/^sgo_[0-9a-f]{64}$/);
  expect(created.record.prefix).toBe(created.token.slice(0, 8));
  const list = await request(owner, "/odata/tokens");
  expect(list.statusCode).toBe(200);
  expect(list.body).not.toContain(created.token);
  const names = list.json().tokens.map((t: { name: string }) => t.name);
  expect(names).toContain("Excel direction");
  // Each member lists only their own tokens.
  expect((await request(reader, "/odata/tokens")).json().tokens).toHaveLength(
    1,
  );
  const stored = await admin.query(
    "SELECT token_hash FROM odata_feed_tokens WHERE id=$1",
    [created.record.id],
  );
  expect(stored.rows[0].token_hash).toHaveLength(64);
  expect(stored.rows[0].token_hash).not.toContain(created.token.slice(4));
  const audit = await admin.query(
    "SELECT action FROM audit_events WHERE org_id=$1 AND resource_id=$2",
    [organization, created.record.id],
  );
  expect(audit.rows.map((r) => r.action)).toEqual(["odata.token.created"]);
  for (const body of [
    { name: "x", expiresInDays: 400 },
    { name: "", expiresInDays: 30 },
    { name: "x".repeat(81), expiresInDays: 30 },
  ])
    expect(
      (await request(owner, "/odata/tokens", "POST", body)).statusCode,
    ).toBe(400);
  // A reader cannot revoke the owner's token.
  expect(
    (await request(reader, `/odata/tokens/${created.record.id}`, "DELETE"))
      .statusCode,
  ).toBe(404);
});

it("serves the service document and a valid $metadata", async () => {
  const service = await feed("", tokens["owner"]!);
  expect(service.status).toBe(200);
  expect(service.headers.get("odata-version")).toBe("4.0");
  expect(service.headers.get("content-type")).toContain(
    "odata.metadata=minimal",
  );
  expect(service.json()).toEqual({
    "@odata.context": `${origin}/odata/v1/$metadata`,
    value: ["Catalogs", "Categories", "Diagrams"].map((name) => ({
      name,
      kind: "EntitySet",
      url: name,
    })),
  });
  const metadata = await feed("$metadata", tokens["owner"]!);
  expect(metadata.status).toBe(200);
  expect(metadata.headers.get("content-type")).toContain("application/xml");
  expect(metadata.text).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>/);
  expect(metadata.text).toContain('<edmx:Edmx Version="4.0"');
  for (const fragment of [
    '<EntitySet Name="Diagrams" EntityType="Scalengi.Catalog.Diagram">',
    '<Property Name="hierarchyNumber" Type="Edm.String" Nullable="true"/>',
    '<NavigationProperty Name="Children" Type="Collection(Scalengi.Catalog.Diagram)" Partner="Parent"/>',
  ])
    expect(metadata.text).toContain(fragment);
});

it("refuses missing, unknown, revoked and expired tokens without saying why", async () => {
  for (const credential of [null, "sgo_" + "0".repeat(64), "not-a-token"]) {
    const response = await feed("Diagrams", credential);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'Basic realm="Scalengi OData"',
    );
    expect(response.json().error.code).toBe("UNAUTHORIZED");
  }
  // The session cookie never opens the feed.
  const cookie = await fetch(`${app.base}/odata/v1/Diagrams`, {
    headers: { cookie: `scalengi_session=${owner.user.id}` },
  });
  expect(cookie.status).toBe(401);
  // A feed token never opens the workspace API.
  const api = await app.inject({
    url: "/api/v1/catalogs",
    headers: {
      authorization: `Bearer ${tokens["owner"]}`,
      "x-organization-id": organization,
    },
  });
  expect(api.statusCode).toBe(401);
  const revoked = await token(owner, organization, "À révoquer");
  expect((await feed("Catalogs", revoked.token)).status).toBe(200);
  expect(
    (await request(owner, `/odata/tokens/${revoked.record.id}`, "DELETE"))
      .statusCode,
  ).toBe(200);
  expect((await feed("Catalogs", revoked.token)).status).toBe(401);
  const listed = (await request(owner, "/odata/tokens")).json().tokens;
  expect(
    listed.find((t: { id: string }) => t.id === revoked.record.id).revokedAt,
  ).not.toBeNull();
  const audit = await admin.query(
    "SELECT action FROM audit_events WHERE org_id=$1 AND resource_id=$2 ORDER BY id",
    [organization, revoked.record.id],
  );
  expect(audit.rows.map((r) => r.action)).toEqual([
    "odata.token.created",
    "odata.token.revoked",
  ]);
  const expired = await token(owner, organization, "Expiré");
  await admin.query(
    "UPDATE odata_feed_tokens SET created_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE id=$1",
    [expired.record.id],
  );
  expect((await feed("Catalogs", expired.token)).status).toBe(401);
});

// A member deletes their own tokens, revoked or active; the secret is gone for good.
it("deletes a revoked or active token for its owner only, with an audit trace", async () => {
  // Token issuance has a tight budget that the suite already spends: these tokens are
  // written directly, with a secret whose digest the feed can resolve.
  const stored = async (name: string, revoked: boolean) => {
    const secret = `sgo_${randomBytes(32).toString("hex")}`;
    const record = { id: randomUUID() };
    await admin.query(
      "INSERT INTO odata_feed_tokens(org_id,id,user_id,name,prefix,token_hash,expires_at,revoked_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '30 days',CASE WHEN $7 THEN now() END)",
      [
        organization,
        record.id,
        owner.user.id,
        name,
        secret.slice(0, 8),
        createHash("sha256").update(secret).digest("hex"),
        revoked,
      ],
    );
    return { token: secret, record };
  };
  const live = await stored("À supprimer actif", false);
  expect((await feed("Catalogs", live.token)).status).toBe(200);
  const path = `/odata/tokens/${live.record.id}/permanent`;
  // Nobody else may delete it, and an unknown token is not found.
  expect((await request(reader, path, "DELETE")).statusCode).toBe(404);
  expect(
    (
      await request(
        owner,
        "/odata/tokens/00000000-0000-4000-8000-00000000dead/permanent",
        "DELETE",
      )
    ).statusCode,
  ).toBe(404);
  expect((await request(owner, path, "DELETE")).statusCode).toBe(200);
  expect((await feed("Catalogs", live.token)).status).toBe(401);
  expect((await request(owner, path, "DELETE")).statusCode).toBe(404);
  const listed = (await request(owner, "/odata/tokens")).json().tokens;
  expect(listed.some((t: { id: string }) => t.id === live.record.id)).toBe(
    false,
  );
  const remaining = await admin.query(
    "SELECT 1 FROM odata_feed_tokens WHERE id=$1",
    [live.record.id],
  );
  expect(remaining.rowCount).toBe(0);
  const revoked = await stored("À supprimer révoqué", true);
  expect(
    (
      await request(
        owner,
        `/odata/tokens/${revoked.record.id}/permanent`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  const audit = await admin.query(
    "SELECT e.resource_id::text AS id,e.action,e.resource_name,e.details FROM audit_events e WHERE e.org_id=$1 AND e.resource_id=ANY($2::uuid[]) AND e.action='odata.token.deleted' ORDER BY e.id",
    [organization, [live.record.id, revoked.record.id]],
  );
  expect(audit.rows).toEqual([
    {
      id: live.record.id,
      action: "odata.token.deleted",
      resource_name: "À supprimer actif",
      details: { wasRevoked: false },
    },
    {
      id: revoked.record.id,
      action: "odata.token.deleted",
      resource_name: "À supprimer révoqué",
      details: { wasRevoked: true },
    },
  ]);
});

it("accepts the token as Basic password and returns the catalogue structure", async () => {
  const basic = await feed("Diagrams?$count=true", tokens["owner"]!, "Basic");
  expect(basic.status).toBe(200);
  const body = basic.json();
  expect(body["@odata.context"]).toBe(`${origin}/odata/v1/$metadata#Diagrams`);
  expect(body["@odata.count"]).toBe(7);
  const tree = (body.value as Diagram[]).map((d) => [
    d.name,
    d.level,
    d.hierarchyNumber,
    d.levelLabel,
  ]);
  // Industrie (no numbering) sorts before Processus métier.
  expect(tree).toEqual([
    ["Usine", 1, null, null],
    ["Piloter la performance", 1, "1.0", "Catégorie"],
    ["Revue mensuelle", 2, "1.1", "Groupe de processus"],
    ["Délivrer les produits", 1, "2.0", "Catégorie"],
    ["Gérer les commandes", 2, "2.1", "Groupe de processus"],
    ["Traiter une commande", 3, "2.1.1", "Processus"],
    ["Projet confidentiel", 1, "3.0", "Catégorie"],
  ]);
  const order = (body.value as Diagram[]).find(
    (d) => d.id === diagrams["order"],
  );
  expect(order).toMatchObject({
    parentId: diagrams["orders"],
    catalogId: processus,
    categoryId: rows["realiser"],
    status: "active",
  });
  const catalogs = (await feed("Catalogs", tokens["owner"]!)).json().value;
  expect(catalogs.map((c: { name: string }) => c.name)).toEqual([
    "Industrie",
    "Processus métier",
  ]);
  expect(catalogs[1]).toMatchObject({
    showNumbering: true,
    level1Label: "Catégorie",
    level4Label: null,
    diagramCount: 6,
  });
  const categories = (await feed("Categories", tokens["owner"]!)).json().value;
  expect(categories.map((c: { name: string }) => c.name)).toEqual([
    "Piloter",
    "Réaliser",
  ]);
});

it("narrows to one catalogue by filter, navigation or scoped service root", async () => {
  const filtered = await feed(
    `Diagrams?$filter=catalogId eq ${processus} and level eq 1&$select=name,hierarchyNumber&$orderby=hierarchyNumber desc`,
    tokens["owner"]!,
  );
  expect(filtered.status).toBe(200);
  expect(filtered.json()).toEqual({
    "@odata.context": `${origin}/odata/v1/$metadata#Diagrams(name,hierarchyNumber)`,
    value: [
      { name: "Projet confidentiel", hierarchyNumber: "3.0" },
      { name: "Délivrer les produits", hierarchyNumber: "2.0" },
      { name: "Piloter la performance", hierarchyNumber: "1.0" },
    ],
  });
  const navigation = await feed(
    `Catalogs(${processus})/Diagrams/$count`,
    tokens["owner"]!,
  );
  expect(navigation.headers.get("content-type")).toContain("text/plain");
  expect(navigation.text).toBe("6");
  const scoped = await feed(`catalog/${processus}/Diagrams`, tokens["owner"]!);
  expect(scoped.json()["@odata.context"]).toBe(
    `${origin}/odata/v1/catalog/${processus}/$metadata#Diagrams`,
  );
  expect(scoped.json().value).toHaveLength(6);
  const scopedCatalogs = await feed(
    `catalog/${processus}/Catalogs`,
    tokens["owner"]!,
  );
  expect(scopedCatalogs.json().value).toHaveLength(1);
  const children = await feed(
    `Diagrams(${diagrams["deliver"]})?$expand=Children,Parent&$select=name`,
    tokens["owner"]!,
  );
  expect(children.json()).toMatchObject({
    "@odata.context": `${origin}/odata/v1/$metadata#Diagrams(name,Children(),Parent())/$entity`,
    name: "Délivrer les produits",
    Parent: null,
    Children: [{ name: "Gérer les commandes", level: 2 }],
  });
  const parent = await feed(
    `Diagrams(${diagrams["pilot"]})/Parent`,
    tokens["owner"]!,
  );
  expect(parent.status).toBe(204);
  const status = await feed(
    "Diagrams?$filter=status eq 'draft'&$select=name",
    tokens["owner"]!,
  );
  expect(status.json().value).toEqual([{ name: "Gérer les commandes" }]);
});

it("applies rights before counting and paging", async () => {
  const all = await feed("Diagrams?$count=true", tokens["reader"]!);
  expect(all.status).toBe(200);
  // Only the shared branch: the hidden parent and the secret never count.
  // the Brouillon entry is hidden from a reader and the numbers come from the
  // whole hierarchy, with gaps.
  expect(all.json()["@odata.count"]).toBe(2);
  expect(
    (all.json().value as Diagram[]).map((d) => [d.name, d.hierarchyNumber]),
  ).toEqual([
    ["Délivrer les produits", "2.0"],
    ["Traiter une commande", "2.1.1"],
  ]);
  const page = await feed(
    "Diagrams?$count=true&$top=1&$skip=1",
    tokens["reader"]!,
  );
  expect(page.json()["@odata.count"]).toBe(2);
  expect(page.json().value.map((d: Diagram) => d.name)).toEqual([
    "Traiter une commande",
  ]);
  expect((await feed("Diagrams/$count", tokens["reader"]!)).text).toBe("2");
  const catalogs = (await feed("Catalogs", tokens["reader"]!)).json().value;
  expect(catalogs).toHaveLength(1);
  expect(catalogs[0]).toMatchObject({ id: processus, diagramCount: 2 });
  for (const path of [
    `catalog/${industrie}/Diagrams`,
    `Diagrams(${diagrams["secret"]})`,
    `Catalogs(${industrie})`,
  ])
    expect((await feed(path, tokens["reader"]!)).status).toBe(404);
  expect(
    (
      await feed(
        `Diagrams?$filter=id eq ${diagrams["secret"]}&$count=true`,
        tokens["reader"]!,
      )
    ).json()["@odata.count"],
  ).toBe(0);
});

it("keeps other organizations and departed members out", async () => {
  const outsider = await feed("Diagrams?$count=true", tokens["outsider"]!);
  expect(outsider.status).toBe(200);
  expect(outsider.json()["@odata.count"]).toBe(0);
  expect(
    (await feed(`Catalogs(${processus})`, tokens["outsider"]!)).status,
  ).toBe(404);
  expect(
    (await feed(`catalog/${processus}/Diagrams`, tokens["outsider"]!)).status,
  ).toBe(404);
  expect((await feed("Catalogs", tokens["leaver"]!)).status).toBe(200);
  await admin.query(
    "UPDATE memberships SET deactivated_at=now() WHERE org_id=$1 AND user_id=$2",
    [organization, leaver.user.id],
  );
  expect((await feed("Catalogs", tokens["leaver"]!)).status).toBe(401);
});

it("pages large sets with an absolute @odata.nextLink", async () => {
  await admin.query(
    "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) SELECT $1,$2,gen_random_uuid(),$3,'Lot '||lpad(i::text,4,'0'),'draft' FROM generate_series(1,520) i",
    [organization, industrie, owner.user.id],
  );
  const first = await feed(
    `catalog/${industrie}/Diagrams?$count=true&$select=name&$orderby=name`,
    tokens["owner"]!,
  );
  const body = first.json();
  expect(body["@odata.count"]).toBe(521);
  expect(body.value).toHaveLength(500);
  expect(body["@odata.nextLink"]).toBe(
    `${origin}/odata/v1/catalog/${industrie}/Diagrams?$count=true&$select=name&$orderby=name&$skiptoken=500`,
  );
  const next = await feed(
    body["@odata.nextLink"].slice(`${origin}/odata/v1/`.length),
    tokens["owner"]!,
  );
  const rest = next.json();
  expect(rest.value).toHaveLength(21);
  expect(rest["@odata.nextLink"]).toBeUndefined();
  expect(rest.value.at(-1).name).toBe("Usine");
  const capped = await feed(
    `catalog/${industrie}/Diagrams?$top=510&$select=name`,
    tokens["owner"]!,
  );
  expect(capped.json().value).toHaveLength(500);
  const tail = await feed(
    capped.json()["@odata.nextLink"].slice(`${origin}/odata/v1/`.length),
    tokens["owner"]!,
  );
  expect(tail.json().value).toHaveLength(10);
  expect(tail.json()["@odata.nextLink"]).toBeUndefined();
});

it("answers malformed queries with OData errors", async () => {
  for (const [path, status, code] of [
    ["Diagrams?$filter=owner eq 'x'", 400, "ODATA_INVALID_QUERY"],
    ["Diagrams?$filter=level eq", 400, "ODATA_INVALID_QUERY"],
    ["Diagrams?$search=x", 501, "ODATA_NOT_IMPLEMENTED"],
    ["Diagrams?$format=xml", 406, "ODATA_FORMAT_NOT_ACCEPTABLE"],
    ["Diagrams(12)", 400, "ODATA_INVALID_KEY"],
    ["Processes", 404, "NOT_FOUND"],
  ] as const) {
    const response = await feed(path, tokens["owner"]!);
    expect(response.status, path).toBe(status);
    expect(response.json().error.code, path).toBe(code);
    expect(typeof response.json().error.message).toBe("string");
  }
});

it("recipe: reads the feed like Power BI (service, $metadata, every page)", async () => {
  // Plain HTTP client, Basic authentication, links followed as given by the server.
  const basic = `Basic ${Buffer.from(`analyste:${tokens["owner"]}`).toString("base64")}`;
  const get = async (target: string) => {
    const response = await fetch(target.replace(origin, app.base), {
      headers: {
        authorization: basic,
        accept: "application/json;odata.metadata=minimal",
        "odata-maxversion": "4.0",
        "odata-version": "4.0",
      },
    });
    expect(response.status, target).toBe(200);
    expect(response.headers.get("odata-version")).toBe("4.0");
    return response;
  };
  const root = `${origin}/odata/v1/`;
  const service = (await (await get(root)).json()) as {
    value: { url: string; name: string }[];
  };
  const metadata = await (await get(`${root}$metadata`)).text();
  const sets: Record<string, unknown[]> = {};
  for (const entry of service.value as { url: string; name: string }[]) {
    expect(metadata).toContain(`<EntitySet Name="${entry.name}"`);
    let next: string | undefined = root + entry.url;
    sets[entry.name] = [];
    while (next) {
      const page = (await (await get(next)).json()) as {
        value: unknown[];
        "@odata.nextLink"?: string;
      };
      sets[entry.name]!.push(...page.value);
      next = page["@odata.nextLink"];
    }
  }
  expect(sets["Catalogs"]).toHaveLength(2);
  expect(sets["Categories"]).toHaveLength(2);
  expect(sets["Diagrams"]).toHaveLength(527);
  const ids = new Set((sets["Diagrams"] as Diagram[]).map((d) => d.id));
  expect(ids.size).toBe(527);
});
