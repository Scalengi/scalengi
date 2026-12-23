/**
 * OData source feeding an inventory, against a local fake OData
 * service: discovery with Basic authentication, preview of the derived structure,
 * encrypted secret, background runs that replace the attributes and the objects with
 * the feed's (identity kept by key or title, references from other inventories
 * removed), read-only inventory while fed, structure refresh, key collisions, oversize
 * page, refused addresses, rights and isolation between organizations.
 */
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  type IdentitySession,
  inventorySourceSchema,
  inventorySourceDiscoverySchema,
  inventorySourcePreviewSchema,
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

// Obviously fake credentials of the fake service.
const login = "reader";
const password = "fake-odata-pass-for-tests";
const basic = "Basic " + Buffer.from(`${login}:${password}`).toString("base64");

type Row = Record<string, unknown>;
const fake = {
  rows: [] as Row[],
  extra: "",
  mode: "normal" as "normal" | "big" | "foreign-next",
  requests: [] as string[],
};
const metadata = () => `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
 <edmx:DataServices>
  <Schema Namespace="Fake.Model" xmlns="http://docs.oasis-open.org/odata/ns/edm">
   <EntityType Name="Application">
    <Key><PropertyRef Name="Code"/></Key>
    <Property Name="Code" Type="Edm.String" Nullable="false"/>
    <Property Name="Label" Type="Edm.String"/>
    <Property Name="Cost" Type="Edm.Decimal"/>
    <Property Name="Active" Type="Edm.Boolean"/>
    <Property Name="Since" Type="Edm.Date"/>
    <Property Name="Tags" Type="Collection(Edm.String)"/>${fake.extra}
   </EntityType>
   <EntityContainer Name="Container">
    <EntitySet Name="Applications" EntityType="Fake.Model.Application"/>
   </EntityContainer>
  </Schema>
 </edmx:DataServices>
</edmx:Edmx>`;
const service: Server = createServer((request, response) => {
  const target = new URL(request.url ?? "/", "http://127.0.0.1");
  fake.requests.push(target.pathname + target.search);
  if (request.headers.authorization !== basic) {
    response.writeHead(401, { "www-authenticate": "Basic" });
    response.end("denied: secret body never copied");
    return;
  }
  if (
    target.pathname === "/svc/$metadata" ||
    target.pathname === "/v2/$metadata"
  ) {
    response.setHeader("content-type", "application/xml");
    response.end(metadata());
    return;
  }
  if (target.pathname === "/svc/Applications") {
    if (fake.mode === "big") {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({ value: [{ Code: "x".repeat(6 * 1024 * 1024) }] }),
      );
      return;
    }
    // Two rows per page; the next link is relative, as many services send it.
    const skip = Number(target.searchParams.get("$skiptoken") ?? 0);
    const select = (target.searchParams.get("$select") ?? "").split(",");
    const page = fake.rows
      .slice(skip, skip + 2)
      .map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([k]) => select.includes(k)),
        ),
      );
    const next =
      skip + 2 < fake.rows.length
        ? fake.mode === "foreign-next"
          ? `https://elsewhere.invalid/svc/Applications?$skiptoken=${skip + 2}`
          : `Applications?$select=${select.join(",")}&$skiptoken=${skip + 2}`
        : undefined;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        "@odata.context": "$metadata#Applications",
        value: page,
        ...(next ? { "@odata.nextLink": next } : {}),
      }),
    );
    return;
  }
  if (target.pathname === "/v2/Applications") {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        d: {
          results: [
            { Code: "V2", Label: "Ancien", Since: "/Date(1700000000000)/" },
          ],
        },
      }),
    );
    return;
  }
  response.writeHead(404);
  response.end();
});
service.listen(0, "127.0.0.1");
await once(service, "listening");
const address = service.address();
if (!address || typeof address === "string") throw new Error("fake service");
const serviceUrl = `http://127.0.0.1:${address.port}/svc/`;

const users = ["owner", "member", "reader", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, member, reader, outsider] = [
  users[0]!,
  users[1]!,
  users[2]!,
  users[3]!,
];
const origin = "http://localhost";
const app = await createApp(
  {
    ENV: {
      SCALENGI_ODATA_ALLOW_LOCAL: "1",
      SCALENGI_CONNECTOR_KEY:
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    },
  },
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
const inventory = randomUUID();
const attribute = (key: string, type: string, required = false) => ({
  id: randomUUID(),
  key,
  label: key,
  type,
  required,
});
const definition = {
  id: inventory,
  name: "Applications",
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes: [
    attribute("title", "text", true),
    attribute("cost", "number"),
    attribute("active", "boolean"),
    attribute("since", "text"),
    attribute("note", "long_text"),
  ],
};
const projects = randomUUID();
const manual: Record<string, string> = {};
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
const path = `/inventories/${inventory}/source`;
const connection = (extra: Record<string, unknown> = {}) => ({
  serviceUrl,
  authKind: "basic",
  username: login,
  secret: password,
  ...extra,
});
async function source(user = owner) {
  const response = await request(user, path);
  expect(response.statusCode, response.body).toBe(200);
  return inventorySourceSchema.parse(response.json());
}
/** Asks for a run and waits for the background runner to close it. */
async function sync() {
  const asked = await request(owner, `${path}/sync`, "POST", {});
  expect(asked.statusCode, asked.body).toBe(200);
  const before = inventorySourceSchema.parse(asked.json()).runs.length;
  for (let i = 0; i < 100; i++) {
    const state = await source();
    const run = state.runs[0];
    if (
      !state.source?.pending &&
      run &&
      run.status !== "running" &&
      (state.runs.length > before || i > 5)
    )
      return run;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("run not finished");
}
/** Waits for the run the saved configuration asked for. */
async function settle() {
  for (let i = 0; i < 100; i++) {
    const state = await source();
    const run = state.runs[0];
    if (!state.source?.pending && run && run.status !== "running") return run;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("run not finished");
}
async function inventoryDefinition() {
  const response = await request(owner, "/inventories");
  expect(response.statusCode, response.body).toBe(200);
  return (
    response.json() as {
      inventories: {
        id: string;
        version: number;
        fed?: boolean;
        attributes: {
          id: string;
          key: string;
          type: string;
          required: boolean;
        }[];
      }[];
    }
  ).inventories.find((d) => d.id === inventory)!;
}
async function objects() {
  const response = await request(
    owner,
    `/inventories/${inventory}/objects?limit=50`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return inventoryPageSchema.parse(response.json());
}
const byTitle = (page: Awaited<ReturnType<typeof objects>>, title: string) =>
  page.items.find(
    (item) => item.values["Label"] === title || item.values["title"] === title,
  );

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  org = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Source OData",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Source étrangère",
    })
  ).json().id;
  for (const [user, permissions] of [
    [
      member,
      ["process.read", "inventory.read", "inventory.browse", "inventory.edit"],
    ],
    [reader, ["process.read", "inventory.read", "inventory.browse"]],
  ] as const) {
    expect(
      (
        await request(owner, "/members", "POST", {
          email: user.user.email,
          role: "member",
          roleIds: [],
        })
      ).statusCode,
    ).toBe(200);
    const role = (
      await request(owner, "/access-roles", "POST", {
        name: `Rôle ${user.user.displayName}`,
        permissions,
      })
    ).json().id as string;
    expect(
      (
        await request(owner, `/members/${user.user.id}`, "PUT", {
          role: "member",
          accessRoleId: role,
          roleIds: [],
        })
      ).statusCode,
    ).toBe(200);
  }
  const saved = await request(owner, `/inventories/${inventory}`, "PUT", {
    definition,
    expectedVersion: null,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  // Objects entered by hand before the feed: « CRM » is in the feed, « Obsolète » is not.
  for (const title of ["CRM", "Obsolète"]) {
    manual[title] = randomUUID();
    const created = await request(
      owner,
      `/inventories/${inventory}/objects/${manual[title]}`,
      "PUT",
      { values: { title, note: "à la main" }, expectedVersion: null },
    );
    expect(created.statusCode, created.body).toBe(200);
  }
  // A diagram element of a process is linked to each of them.
  const catalog = randomUUID();
  manual["process"] = randomUUID();
  await admin.query(
    "INSERT INTO catalogs(org_id,id,owner_id,name) VALUES($1,$2,$3,'Processus')",
    [org, catalog, owner.user.id],
  );
  await admin.query(
    "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) VALUES($1,$2,$3,$4,'Achats','draft')",
    [org, catalog, manual["process"], owner.user.id],
  );
  await admin.query(
    "INSERT INTO modeling_documents(org_id,id,package_version,libraries,title) VALUES($1,$2,'1.0.0','[]','Achats')",
    [org, manual["process"]],
  );
  for (const [ordinal, title] of ["CRM", "Obsolète"].entries()) {
    await admin.query(
      "INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,label,properties,position,size) VALUES($1,$2,$3,$4,'node','core:activity',$5,'{}',$6,$7)",
      [
        org,
        manual["process"],
        `element-${ordinal}`,
        ordinal,
        title,
        { x: 0, y: 0 },
        { width: 120, height: 60 },
      ],
    );
    await admin.query(
      "INSERT INTO modeling_process_links(org_id,process_id,element_id,target_type,target_id,target_object_id) VALUES($1,$2,$3,'inventory',$4,$4)",
      [org, manual["process"], `element-${ordinal}`, manual[title]],
    );
  }
  // Another inventory points at « Obsolète ».
  const link = attribute("application", "relation");
  const other = await request(owner, `/inventories/${projects}`, "PUT", {
    definition: {
      ...definition,
      id: projects,
      name: "Projets",
      attributes: [
        attribute("title", "text", true),
        {
          ...link,
          relationInventoryId: inventory,
          relationCardinality: "single",
        },
      ],
    },
    expectedVersion: null,
  });
  expect(other.statusCode, other.body).toBe(200);
  manual["project"] = randomUUID();
  const project = await request(
    owner,
    `/inventories/${projects}/objects/${manual["project"]}`,
    "PUT",
    {
      values: { title: "P1", application: manual["Obsolète"] },
      expectedVersion: null,
    },
  );
  expect(project.statusCode, project.body).toBe(200);
  fake.rows = [
    {
      Code: "A1",
      Label: "CRM",
      Cost: "300.5",
      Active: true,
      Since: "2024-01-15",
    },
    { Code: "A2", Label: "ERP", Cost: 1200, Active: false, Since: null },
    {
      Code: "A3",
      Label: "Wiki",
      Cost: null,
      Active: true,
      Since: "2025-06-01",
    },
  ];
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  service.close();
  for (const table of [
    "modeling_process_links",
    "modeling_elements",
    "modeling_documents",
    "processes",
    "catalogs",
    "inventory_source_objects",
    "inventory_source_runs",
    "inventory_sources",
    "inventory_permissions",
    "access_role_permissions",
    "inventory_list_views",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
    "audit_events",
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

it("reads the service with Basic authentication and previews the derived structure", async () => {
  const empty = await source();
  expect(empty).toMatchObject({
    source: null,
    runs: [],
    manageable: true,
    canSync: true,
    encryption: true,
    impact: { objects: 2, linkedObjects: 2, attributes: 5 },
  });
  const denied = await request(owner, `${path}/discover`, "POST", {
    ...connection({ secret: "wrong-fake-pass" }),
  });
  expect(denied.statusCode).toBe(422);
  expect(denied.json().error).toBe("ODATA_AUTH_FAILED");
  expect(denied.body).not.toContain("secret body");
  const discovered = await request(
    owner,
    `${path}/discover`,
    "POST",
    connection(),
  );
  expect(discovered.statusCode, discovered.body).toBe(200);
  const sets = inventorySourceDiscoverySchema.parse(
    discovered.json(),
  ).entitySets;
  expect(sets).toHaveLength(1);
  expect(sets[0]).toMatchObject({ name: "Applications", key: ["Code"] });
  expect(sets[0]!.properties.map((p) => p.name)).toEqual([
    "Code",
    "Label",
    "Cost",
    "Active",
    "Since",
    "Tags",
  ]);
  const preview = await request(owner, `${path}/preview`, "POST", {
    ...connection(),
    entitySet: "Applications",
    keyProperty: "Code",
  });
  expect(preview.statusCode, preview.body).toBe(200);
  const rows = inventorySourcePreviewSchema.parse(preview.json());
  expect(rows.error).toBeNull();
  // The title first, then the key; the collection is left out.
  expect(rows.attributes).toEqual([
    { key: "Label", label: "Label", type: "text", property: "Label" },
    { key: "Code", label: "Code", type: "text", property: "Code" },
    { key: "Cost", label: "Cost", type: "number", property: "Cost" },
    { key: "Active", label: "Active", type: "boolean", property: "Active" },
    { key: "Since", label: "Since", type: "text", property: "Since" },
  ]);
  expect(rows.rows.slice(0, 2)).toEqual([
    {
      key: "A1",
      values: {
        Label: "CRM",
        Code: "A1",
        Cost: 300.5,
        Active: true,
        Since: "2024-01-15",
      },
    },
    {
      key: "A2",
      values: { Label: "ERP", Code: "A2", Cost: 1200, Active: false },
    },
  ]);
  // $select carries the derived properties; $top bounds the preview.
  expect(fake.requests.at(-1)).toBe(
    "/svc/Applications?$select=Code,Label,Cost,Active,Since&$top=20",
  );
  // OData v2 JSON with its /Date()/ form.
  const v2 = await request(owner, `${path}/preview`, "POST", {
    ...connection({ serviceUrl: serviceUrl.replace("/svc/", "/v2/") }),
    entitySet: "Applications",
    keyProperty: "Code",
  });
  expect(v2.json().rows).toEqual([
    {
      key: "V2",
      values: { Label: "Ancien", Code: "V2", Since: "2023-11-14T22:13:20Z" },
    },
  ]);
  // An entity set the service does not declare.
  const unknown = await request(owner, `${path}/preview`, "POST", {
    ...connection(),
    entitySet: "Projects",
    keyProperty: "Code",
  });
  expect(unknown.statusCode).toBe(422);
  expect(unknown.json().error).toBe("ODATA_ENTITY_SET_MISSING");
  // Previewing changes nothing.
  expect((await inventoryDefinition()).attributes).toHaveLength(5);
});

it("stores the secret encrypted, never returns it and never sends it to another host", async () => {
  const saved = await request(owner, path, "PUT", {
    ...connection(),
    entitySet: "Applications",
    keyProperty: "Code",
    schedule: "off",
    expectedVersion: null,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.body).not.toContain(password);
  const state = inventorySourceSchema.parse(saved.json());
  expect(state.source).toMatchObject({
    authKind: "basic",
    username: login,
    hasSecret: true,
    version: 1,
    schedule: "off",
    // Saving connects the feed: its first run is asked for at once.
    pending: true,
  });
  const stored = await admin.query(
    "SELECT secret FROM inventory_sources WHERE org_id=$1 AND inventory_id=$2",
    [org, inventory],
  );
  const bytes: Buffer = stored.rows[0].secret;
  expect(bytes.length).toBe(12 + password.length + 16);
  expect(bytes.toString("latin1")).not.toContain(password);
  const audit = await admin.query(
    "SELECT action FROM audit_events WHERE org_id=$1 AND action LIKE 'inventory.source.%'",
    [org],
  );
  expect(audit.rows.map((r) => r.action)).toContain("inventory.source.saved");
  // Keeping the stored secret works for the same service…
  const kept = await request(
    owner,
    `${path}/discover`,
    "POST",
    connection({ secret: null }),
  );
  expect(kept.statusCode, kept.body).toBe(200);
  // …but a changed host must be given the secret again.
  const moved = await request(owner, `${path}/discover`, "POST", {
    ...connection({
      secret: null,
      serviceUrl: `http://localhost:${address.port}/svc/`,
    }),
  });
  expect(moved.statusCode).toBe(409);
  expect(moved.json().error).toBe("ODATA_SECRET_REQUIRED");
  const conflict = await request(owner, path, "PUT", {
    ...connection({ secret: null }),
    entitySet: "Applications",
    keyProperty: "Code",
    schedule: "off",
    expectedVersion: 7,
  });
  expect(conflict.statusCode).toBe(409);
});

it("replaces the attributes and the objects with the feed's, keeping identities it can", async () => {
  const first = await settle();
  expect(first).toMatchObject({
    status: "succeeded",
    trigger: "manual",
    created: 2,
    updated: 1,
    missing: 1,
    error: null,
  });
  const fed = await inventoryDefinition();
  expect(fed.fed).toBe(true);
  expect(fed.attributes.map((a) => [a.key, a.type, a.required])).toEqual([
    ["Label", "text", false],
    ["Code", "text", true],
    ["Cost", "number", false],
    ["Active", "boolean", false],
    ["Since", "text", false],
  ]);
  let page = await objects();
  expect(page.total).toBe(3);
  expect(page.inventory.fed).toBe(true);
  expect(page.sourceAttributes).toEqual([
    "Label",
    "Code",
    "Cost",
    "Active",
    "Since",
  ]);
  // « CRM », entered by hand, is recognised by its title: same object, the feed's values.
  const crm = byTitle(page, "CRM")!;
  expect(crm.id).toBe(manual["CRM"]);
  expect(crm.source).toEqual({ key: "A1", missing: false });
  expect(crm.values).toEqual({
    Label: "CRM",
    Code: "A1",
    Cost: 300.5,
    Active: true,
    Since: "2024-01-15",
  });
  // « Obsolète » is gone, and so is the reference the other inventory held to it.
  expect(byTitle(page, "Obsolète")).toBeUndefined();
  const project = await request(
    owner,
    `/inventories/${projects}/objects/${manual["project"]}`,
  );
  expect(project.json().values).toEqual({ title: "P1" });
  // The diagram keeps its link to « CRM »; the one to « Obsolète » went with it.
  const links = await admin.query(
    "SELECT element_id,target_object_id FROM modeling_process_links WHERE org_id=$1 ORDER BY element_id",
    [org],
  );
  expect(links.rows).toEqual([
    { element_id: "element-0", target_object_id: manual["CRM"] },
  ]);
  expect((await source()).impact).toEqual({
    objects: 3,
    linkedObjects: 1,
    attributes: 5,
  });
  // Read-only while fed: objects, their creation, deletion, bulk changes, attributes.
  const locked = await request(
    member,
    `/inventories/${inventory}/objects/${crm.id}`,
    "PUT",
    { values: { ...crm.values, Cost: 1 }, expectedVersion: crm.version },
  );
  expect(locked.statusCode).toBe(409);
  expect(locked.json().error).toBe("INVENTORY_SOURCE_LOCKED");
  const added = await request(
    member,
    `/inventories/${inventory}/objects/${randomUUID()}`,
    "PUT",
    { values: { Label: "Nouveau", Code: "Z9" }, expectedVersion: null },
  );
  expect(added.json().error).toBe("INVENTORY_SOURCE_LOCKED");
  const removed = await request(
    member,
    `/inventories/${inventory}/objects/${crm.id}`,
    "DELETE",
    { expectedVersion: crm.version },
  );
  expect(removed.json().error).toBe("INVENTORY_SOURCE_LOCKED");
  const bulk = await request(
    member,
    `/inventories/${inventory}/objects/bulk`,
    "POST",
    {
      items: [{ id: crm.id, expectedVersion: crm.version }],
      delete: true,
    },
  );
  expect(bulk.json().error).toBe("INVENTORY_SOURCE_LOCKED");
  const reshaped = await request(owner, `/inventories/${inventory}`, "PUT", {
    definition: {
      ...definition,
      attributes: [...fed.attributes, attribute("extra", "text")].map(
        ({ id, key, type, required }) => ({
          id,
          key,
          label: key,
          type,
          required,
        }),
      ),
    },
    expectedVersion: fed.version,
  });
  expect(reshaped.statusCode).toBe(409);
  expect(reshaped.json().error).toBe("INVENTORY_SOURCE_LOCKED");
  // Its name, icon and colour stay the inventory's.
  const renamed = await request(owner, `/inventories/${inventory}`, "PUT", {
    definition: {
      ...definition,
      name: "Applications SI",
      attributes: fed.attributes.map(({ id, key, type, required }) => ({
        id,
        key,
        label: key,
        type,
        required,
      })),
    },
    expectedVersion: fed.version,
  });
  expect(renamed.statusCode, renamed.body).toBe(200);
  // Same feed again: nothing changes.
  expect(await sync()).toMatchObject({ created: 0, updated: 0, missing: 0 });
  // The feed changes: one row updated, one gone, one new.
  fake.rows = [
    { Code: "A1", Label: "CRM", Cost: 350, Active: true, Since: "2024-01-15" },
    {
      Code: "A3",
      Label: "Wiki",
      Cost: null,
      Active: true,
      Since: "2025-06-01",
    },
    { Code: "A4", Label: "Paie", Cost: 80, Active: "oui", Since: null },
  ];
  expect(await sync()).toMatchObject({
    status: "succeeded",
    created: 1,
    updated: 1,
    missing: 1,
  });
  page = await objects();
  expect(page.total).toBe(3);
  expect(byTitle(page, "CRM")!.id).toBe(manual["CRM"]);
  expect(byTitle(page, "CRM")!.values["Cost"]).toBe(350);
  expect(byTitle(page, "ERP")).toBeUndefined();
  expect(byTitle(page, "Paie")!.values["Active"]).toBe(true);
  // The structure changes: a new property comes, attribute ids stay.
  const costId = fed.attributes.find((a) => a.key === "Cost")!.id;
  fake.extra = '\n    <Property Name="Owner" Type="Edm.String"/>';
  fake.rows = fake.rows.map((row) => ({ ...row, Owner: "DSI" }));
  expect(await sync()).toMatchObject({ status: "succeeded", updated: 3 });
  const grown = await inventoryDefinition();
  expect(grown.attributes.map((a) => a.key)).toEqual([
    "Label",
    "Code",
    "Cost",
    "Active",
    "Since",
    "Owner",
  ]);
  expect(grown.attributes.find((a) => a.key === "Cost")!.id).toBe(costId);
  expect(byTitle(await objects(), "Wiki")!.values["Owner"]).toBe("DSI");
  fake.extra = "";
  fake.rows = fake.rows.map((row) => {
    const { Owner, ...rest } = row;
    void Owner;
    return rest;
  });
  expect(await sync()).toMatchObject({ status: "succeeded" });
  const audit = await admin.query(
    "SELECT details FROM audit_events WHERE org_id=$1 AND action='inventory.source.synced' ORDER BY id",
    [org],
  );
  expect(audit.rows[0].details).toMatchObject({ removed: 1, structure: true });
}, 30000);

it("fails a run atomically on duplicate keys, oversize pages, foreign next links and a stopped service", async () => {
  const before = (await objects()).items.map((i) => i.version).sort();
  fake.rows = [
    { Code: "B1", Label: "Un", Cost: 1, Active: true, Since: null },
    { Code: "B1", Label: "Deux", Cost: 2, Active: true, Since: null },
  ];
  expect(await sync()).toMatchObject({
    status: "failed",
    error: "ODATA_KEY_DUPLICATE",
    errorDetail: "B1",
    created: 0,
  });
  fake.rows = [
    { Code: "C1", Label: "Un", Cost: "douze", Active: true, Since: null },
  ];
  expect(await sync()).toMatchObject({
    status: "failed",
    error: "ODATA_VALUE_INVALID",
    errorDetail: "Cost",
  });
  fake.rows = [
    { Code: "D1", Label: "Un", Cost: 1, Active: true, Since: null },
    { Code: "D2", Label: "Deux", Cost: 1, Active: true, Since: null },
    { Code: "D3", Label: "Trois", Cost: 1, Active: true, Since: null },
  ];
  fake.mode = "foreign-next";
  expect(await sync()).toMatchObject({
    status: "failed",
    error: "ODATA_NEXT_LINK_REFUSED",
  });
  fake.mode = "big";
  expect(await sync()).toMatchObject({
    status: "failed",
    error: "ODATA_PAGE_TOO_LARGE",
  });
  fake.mode = "normal";
  expect((await objects()).items.map((i) => i.version).sort()).toEqual(before);
  const audit = await admin.query(
    "SELECT count(*)::int AS n FROM audit_events WHERE org_id=$1 AND action='inventory.source.sync.failed'",
    [org],
  );
  expect(audit.rows[0].n).toBeGreaterThanOrEqual(4);
  // Runs never store a credential or a remote body.
  const runs = await admin.query(
    "SELECT coalesce(error,'')||coalesce(error_detail,'') AS text FROM inventory_source_runs WHERE org_id=$1",
    [org],
  );
  for (const row of runs.rows) expect(row.text).not.toContain(password);
});

it("keeps the objects and their links when the feed shrinks, until somebody confirms", async () => {
  const usual = fake.rows;
  const row = (code: string) => ({
    Code: code,
    Label: `Application ${code}`,
    Cost: 1,
    Active: true,
    Since: null,
  });
  const complete = ["A1", "S2", "S3", "S4", "S5", "S6"].map(row);
  const accept = (run: string) =>
    request(owner, `${path}/sync`, "POST", { acceptRun: run });
  const links = async () =>
    (
      await admin.query(
        "SELECT target_object_id AS id FROM modeling_process_links WHERE org_id=$1",
        [org],
      )
    ).rows.map((l) => l.id);
  // Two of the three known objects leave: too few to look like a truncated answer.
  fake.rows = complete;
  expect(await sync()).toMatchObject({ status: "succeeded", missing: 2 });
  const before = (await objects()).items.map((i) => [i.id, i.version]).sort();
  const linked = await links();
  expect(linked).toEqual([manual["CRM"]]);

  // Half of the feed, without the linked object: nothing moves, run after run.
  fake.rows = complete.slice(3);
  const refused = await sync();
  expect(refused).toMatchObject({
    status: "failed",
    error: "ODATA_FEED_SHRUNK",
    errorDetail: "3/6",
    missing: 0,
  });
  const again = await sync();
  expect(again.error).toBe("ODATA_FEED_SHRUNK");
  expect((await objects()).items.map((i) => [i.id, i.version]).sort()).toEqual(
    before,
  );
  expect(await links()).toEqual(linked);

  // Only the last refusal can be confirmed, by somebody who manages the source.
  expect((await accept(refused.id)).statusCode).toBe(409);
  expect((await accept(randomUUID())).statusCode).toBe(409);
  const stranger = await request(reader, `${path}/sync`, "POST", {
    acceptRun: again.id,
  });
  expect(stranger.statusCode).toBe(403);

  // The complete feed is back: identities and links never left.
  fake.rows = complete;
  expect(await sync()).toMatchObject({ created: 0, updated: 0, missing: 0 });
  expect(await links()).toEqual(linked);

  // A confirmation covers what was shown, not a larger loss.
  fake.rows = complete.slice(0, 3);
  const shown = await sync();
  expect(shown.errorDetail).toBe("3/6");
  fake.rows = complete.slice(0, 1);
  expect((await accept(shown.id)).statusCode).toBe(200);
  const larger = await settle();
  expect(larger).toMatchObject({
    error: "ODATA_FEED_SHRUNK",
    errorDetail: "5/6",
  });
  expect((await accept(larger.id)).statusCode).toBe(200);
  expect(await settle()).toMatchObject({ status: "succeeded", missing: 5 });
  expect((await source()).runs[1]!.error).toBe("ODATA_FEED_SHRINK_ACCEPTED");
  expect(await links()).toEqual(linked);

  // Another key was confirmed on the connection screen: its first run replaces all.
  fake.rows = complete;
  expect(await sync()).toMatchObject({ created: 5 });
  const connect = async (keyProperty: string) => {
    const version = (await source()).source!.version;
    const saved = await request(owner, path, "PUT", {
      ...connection(),
      secret: password,
      entitySet: "Applications",
      keyProperty,
      schedule: "off",
      scheduleEvery: 1,
      expectedVersion: version,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    return settle();
  };
  expect(await connect("Label")).toMatchObject({
    status: "succeeded",
    missing: 6,
    created: 6,
  });
  // The next one is guarded again.
  fake.rows = complete.slice(3);
  expect((await sync()).error).toBe("ODATA_FEED_SHRUNK");
  fake.rows = usual;
  expect(await connect("Code")).toMatchObject({ status: "succeeded" });
  await admin.query("UPDATE inventory_sources SET version=1 WHERE org_id=$1", [
    org,
  ]);
}, 60000);

it("keeps the relations people add to a fed inventory across runs", async () => {
  // The feed owns the attributes and the objects; relations and links stay people's.
  // The rows already fed stay: losing them all would be refused as a truncated answer.
  const usual = fake.rows;
  const rows = [
    { Code: "A1", Label: "CRM", Cost: 1, Active: true, Since: null },
    { Code: "A3", Label: "Wiki", Cost: 2, Active: true, Since: null },
    ...usual,
  ];
  fake.rows = rows;
  expect(await sync()).toMatchObject({ status: "succeeded" });
  const relation = {
    id: randomUUID(),
    key: "projects",
    sourceTypeId: inventory,
    targetTypeId: projects,
    forwardLabel: "est visée par",
    reverseLabel: "vise",
    description: "",
    targetsPerSource: "multiple",
    sourcesPerTarget: "multiple",
    targetRequired: false,
    sourceRequired: false,
    symmetric: false,
    acyclic: false,
  };
  const saved = await request(
    owner,
    `/inventory/relations/${relation.id}`,
    "PUT",
    { relation, expectedVersion: null },
  );
  expect(saved.statusCode, saved.body).toBe(200);
  const target = byTitle(await objects(), "CRM")!;
  const linked = await request(
    owner,
    `/inventories/${inventory}/objects/${target.id}/links`,
    "POST",
    {
      add: [
        {
          relationId: relation.id,
          direction: "forward",
          objectId: manual["project"],
        },
      ],
      remove: [],
    },
  );
  expect(linked.statusCode, linked.body).toBe(200);
  fake.rows = [{ ...rows[0]!, Cost: 301 }, ...rows.slice(1)];
  expect(await sync()).toMatchObject({ status: "succeeded", updated: 1 });
  expect(byTitle(await objects(), "CRM")!.values).toMatchObject({
    Cost: 301,
    projects: [manual["project"]],
  });
  // A row that leaves the feed takes its links with it.
  fake.rows = rows.slice(1);
  expect(await sync()).toMatchObject({ status: "succeeded", missing: 1 });
  fake.rows = rows;
  expect(await sync()).toMatchObject({ status: "succeeded", created: 1 });
  expect(byTitle(await objects(), "CRM")!.values["projects"]).toBeUndefined();
  fake.rows = usual;
  expect(await sync()).toMatchObject({ status: "succeeded", missing: 2 });
});

it("refuses private, loopback-only-in-tests and metadata addresses", async () => {
  for (const address of [
    "http://10.0.0.1/svc/",
    "http://192.168.1.10/svc/",
    "http://169.254.169.254/latest/",
    "http://[fd00::1]/svc/",
  ]) {
    const refused = await request(owner, `${path}/discover`, "POST", {
      ...connection({ serviceUrl: address }),
    });
    expect(refused.statusCode, address).toBe(400);
    expect(refused.json().error).toBe("ODATA_ADDRESS_REFUSED");
  }
  const credentials = await request(owner, `${path}/discover`, "POST", {
    ...connection({
      serviceUrl: `http://${login}:x@127.0.0.1:${address.port}/svc/`,
    }),
  });
  expect(credentials.json().error).toBe("ODATA_URL_INVALID");
});

it("keeps configuration and runs to managers and isolates organizations", async () => {
  expect((await source(reader)).manageable).toBe(false);
  expect((await source(reader)).canSync).toBe(false);
  // A reader only learns that the inventory is fed from outside.
  const seen = await source(reader);
  expect(seen.source).toBeNull();
  expect(seen.runs).toEqual([]);
  expect(seen.external).toBe(true);
  expect((await request(reader, `${path}/sync`, "POST", {})).statusCode).toBe(
    403,
  );
  const editor = await source(member);
  // Synchronizing is for odata.manage only, not inventory.edit.
  expect(editor).toMatchObject({ manageable: false, canSync: false });
  expect((await request(member, `${path}/sync`, "POST", {})).statusCode).toBe(
    403,
  );
  expect(
    (await request(member, `${path}/discover`, "POST", connection()))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await request(member, path, "PUT", {
        ...connection(),
        entitySet: "Applications",
        keyProperty: "Code",
        schedule: "off",
        expectedVersion: 1,
      })
    ).statusCode,
  ).toBe(403);
  expect((await request(outsider, path)).statusCode).toBe(403);
  expect(
    (await request(outsider, path, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  // A restricted inventory without a share hides its source from the editor.
  expect(
    (
      await request(owner, `/inventories/${inventory}/access`, "PUT", {
        restricted: true,
      })
    ).statusCode,
  ).toBe(200);
  expect((await request(member, path)).statusCode).toBe(404);
  expect((await request(member, `${path}/sync`, "POST", {})).statusCode).toBe(
    404,
  );
  await request(owner, `/inventories/${inventory}/access`, "PUT", {
    restricted: false,
  });
});

it("records an unreachable service and a schedule, then deletion keeps the objects editable", async () => {
  fake.rows = [
    { Code: "A1", Label: "CRM", Cost: 350, Active: true, Since: "2024-01-15" },
  ];
  const unreachable = (
    schedule: string,
    scheduleEvery: number,
    expectedVersion: number,
  ) =>
    request(owner, path, "PUT", {
      ...connection({ secret: null, serviceUrl: "http://127.0.0.1:9/svc/" }),
      secret: password,
      entitySet: "Applications",
      keyProperty: "Code",
      schedule,
      scheduleEvery,
      expectedVersion,
    });
  // Every N minutes, hours or days; at least 15 minutes.
  expect((await unreachable("minutes", 10, 1)).statusCode).toBe(400);
  expect((await unreachable("hours", 0, 1)).statusCode).toBe(400);
  const minutes = await unreachable("minutes", 30, 1);
  expect(minutes.statusCode, minutes.body).toBe(200);
  const often = inventorySourceSchema.parse(minutes.json()).source!;
  expect(often).toMatchObject({ schedule: "minutes", scheduleEvery: 30 });
  const wait = new Date(often.nextRunAt!).getTime() - Date.now();
  expect(wait).toBeGreaterThan(29 * 60 * 1000);
  expect(wait).toBeLessThan(31 * 60 * 1000);
  const scheduled = await unreachable("days", 1, often.version);
  expect(scheduled.statusCode, scheduled.body).toBe(200);
  const state = inventorySourceSchema.parse(scheduled.json());
  expect(state.source?.schedule).toBe("days");
  expect(
    new Date(state.source!.nextRunAt!).getTime() - Date.now(),
  ).toBeGreaterThan(23 * 3600 * 1000);
  expect(await sync()).toMatchObject({
    status: "failed",
    error: "ODATA_UNREACHABLE",
  });
  const total = (await objects()).total;
  const removed = await request(owner, path, "DELETE");
  expect(removed.statusCode, removed.body).toBe(200);
  expect(inventorySourceSchema.parse(removed.json()).source).toBeNull();
  const page = await objects();
  expect(page.total).toBe(total);
  expect(page.items.every((item) => item.source == null)).toBe(true);
  expect(page.sourceAttributes).toEqual([]);
  expect(page.inventory.fed).toBe(false);
  // The inventory keeps the feed's attributes and becomes editable again.
  const item = page.items[0]!;
  const edited = await request(
    member,
    `/inventories/${inventory}/objects/${item.id}`,
    "PUT",
    { values: { ...item.values, Cost: 1 }, expectedVersion: item.version },
  );
  expect(edited.statusCode, edited.body).toBe(200);
});
