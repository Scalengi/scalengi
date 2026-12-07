// A process map read from a spreadsheet, created in one transaction:
// categories (the "macro-process" column), diagrams under their parent, BPMN read in
// the browser, what already exists reused, and nothing left behind by a refused node.
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { addNode, validateDocument } from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import { createRegistryFromLibraries } from "@scalengi/modeling/core";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
const registry = createRegistryFromLibraries(bundledLibraries);
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "outsider", "reader"].map((name) => ({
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
  reader = users[2]!;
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
let organization = "",
  foreign = "",
  catalog = "",
  foreignCatalog = "";
type Detail = {
  categories: { id: string; name: string }[];
  processes: {
    id: string;
    name: string;
    description: string;
    parentId: string | null;
    categoryId: string | null;
    hasDiagram: boolean;
  }[];
};
async function detail(id = catalog): Promise<Detail> {
  const response = await request(owner, `/catalogs/${id}`);
  expect(response.statusCode).toBe(200);
  return response.json();
}
const importHierarchy = (
  body: Record<string, unknown>,
  user = owner,
  id = catalog,
) => request(user, `/catalogs/${id}/hierarchy/import`, "POST", body);
/** A small valid diagram: one activity, as a BPMN file would give after decoding. */
async function sampleDocument() {
  const created = await request(
    owner,
    `/catalogs/${catalog}/processes`,
    "POST",
    {
      name: "Gabarit",
    },
  );
  const id = created.json().id;
  const snapshot = await request(owner, `/processes/${id}/document`);
  const document = validateDocument(snapshot.json().document, registry);
  await request(owner, `/catalogs/${catalog}/processes/${id}`, "DELETE");
  return addNode(document, registry, "core:activity", { x: 40, y: 40 });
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
      { metamodel: "empty", name: "Import hiérarchie" },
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
  await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
    organization,
    reader.user.id,
  ]);
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.query(
    "UPDATE processes SET parent_id=NULL WHERE org_id=ANY($1::uuid[])",
    [[organization, foreign]],
  );
  for (const table of [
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
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = ANY($1::uuid[])`,
      [[organization, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});
it("creates categories, diagrams under their parent and their documents at once", async () => {
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Cartographie" })
  ).json().id;
  const document = await sampleDocument();
  const body = {
    requestId: randomUUID(),
    categories: [{ name: "Réaliser" }, { name: "Supporter" }],
    nodes: [
      { name: "Vendre", category: 0 },
      {
        name: "Traiter la commande",
        parent: 0,
        description: "Du devis à la facture",
        document,
      },
      { name: "Livrer", parent: 0 },
      { name: "Recruter", category: 1 },
    ],
  };
  const response = await importHierarchy(body);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ categories: 2, diagrams: 4, documents: 1 });
  const saved = await detail();
  const byName = (name: string) =>
    saved.processes.find((p) => p.name === name)!;
  const category = (name: string) =>
    saved.categories.find((c) => c.name === name)!;
  expect(byName("Vendre")).toMatchObject({
    parentId: null,
    categoryId: category("Réaliser").id,
  });
  expect(byName("Traiter la commande")).toMatchObject({
    parentId: byName("Vendre").id,
    categoryId: category("Réaliser").id,
    description: "Du devis à la facture",
  });
  expect(byName("Livrer").parentId).toBe(byName("Vendre").id);
  expect(byName("Recruter").categoryId).toBe(category("Supporter").id);
  // A level without a file stays an entry without a diagram.
  expect(byName("Vendre").hasDiagram).toBe(false);
  expect(byName("Livrer").hasDiagram).toBe(false);
  expect(byName("Traiter la commande").hasDiagram).toBe(true);
  const imported = await request(
    owner,
    `/processes/${byName("Traiter la commande").id}/document`,
  );
  expect(imported.json().document.nodes).toHaveLength(1);
  // The same request again creates nothing more; another body under its id is refused.
  const replay = await importHierarchy(body);
  expect(replay.json()).toEqual({ categories: 0, diagrams: 0, documents: 0 });
  expect((await detail()).processes).toHaveLength(4);
  expect(
    (await importHierarchy({ ...body, categories: [{ name: "Autre" }] }))
      .statusCode,
  ).toBe(409);
});

it("reuses what the catalog already holds and adds the new levels under it", async () => {
  const before = await detail();
  const vendre = before.processes.find((p) => p.name === "Vendre")!;
  const response = await importHierarchy({
    requestId: randomUUID(),
    categories: [{ name: "Réaliser", existingId: vendre.categoryId }],
    nodes: [
      { name: "Vendre", category: 0, existingId: vendre.id },
      { name: "Facturer", parent: 0 },
      { name: "Relancer", parent: 1 },
    ],
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ categories: 0, diagrams: 2, documents: 0 });
  const after = await detail();
  expect(after.categories).toHaveLength(before.categories.length);
  const facturer = after.processes.find((p) => p.name === "Facturer")!;
  expect(facturer.parentId).toBe(vendre.id);
  expect(after.processes.find((p) => p.name === "Relancer")!.parentId).toBe(
    facturer.id,
  );
});

it("leaves the catalog unchanged when one node is refused", async () => {
  const count = async () => {
    const d = await detail();
    return [d.categories.length, d.processes.length];
  };
  const before = await count();
  const document = await sampleDocument();
  const vendre = (await detail()).processes.find((p) => p.name === "Vendre")!;
  for (const nodes of [
    // A parent after its child.
    [
      { name: "Enfant", parent: 1 },
      { name: "Parent", category: 0 },
    ],
    // A sub-diagram given its own category.
    [
      { name: "Racine", category: 0 },
      { name: "Sous", parent: 0, category: 0 },
    ],
    // A file over a diagram that already exists.
    [{ name: "Vendre", existingId: vendre.id, document }],
    // A sixth level.
    [
      { name: "N1", category: 0 },
      { name: "N2", parent: 0 },
      { name: "N3", parent: 1 },
      { name: "N4", parent: 2 },
      { name: "N5", parent: 3 },
      { name: "N6", parent: 4 },
    ],
    // A file that is not a diagram.
    [{ name: "Cassé", category: 0, document: { nodes: "x" } }],
  ]) {
    const response = await importHierarchy({
      requestId: randomUUID(),
      categories: [{ name: "Nouvelle catégorie" }],
      nodes,
    });
    expect(response.statusCode, JSON.stringify(nodes)).toBeGreaterThanOrEqual(
      400,
    );
    expect(await count()).toEqual(before);
  }
});

it("refuses readers and what belongs to another organization", async () => {
  await admin.query(
    "INSERT INTO catalog_permissions(org_id,catalog_id,id,user_id,permission) VALUES($1,$2,$3,$4,'view')",
    [organization, catalog, randomUUID(), reader.user.id],
  );
  const body = {
    requestId: randomUUID(),
    categories: [],
    nodes: [{ name: "Lecture seule" }],
  };
  expect((await importHierarchy(body, reader)).statusCode).toBe(403);
  foreignCatalog = (
    await request(outsider, "/catalogs", "POST", { name: "Autre" }, foreign)
  ).json().id;
  const foreignCategory = (
    await request(
      outsider,
      `/catalogs/${foreignCatalog}/categories`,
      "POST",
      { name: "Secret" },
      foreign,
    )
  ).json().id;
  const before = (await detail()).processes.length;
  const response = await importHierarchy({
    requestId: randomUUID(),
    categories: [{ name: "Secret", existingId: foreignCategory }],
    nodes: [{ name: "Intrus", category: 0 }],
  });
  expect(response.statusCode).toBeGreaterThanOrEqual(400);
  expect((await detail()).processes.length).toBe(before);
  // Another organization's catalog cannot be the target either.
  expect(
    (
      await importHierarchy(
        { ...body, requestId: randomUUID() },
        owner,
        foreignCatalog,
      )
    ).statusCode,
  ).toBeGreaterThanOrEqual(403);
});

it("needs catalog.import to import, not to create a diagram by hand", async () => {
  // A catalog the member may write to: the default member role holds catalog.import,
  // so the import goes through.
  await admin.query(
    "UPDATE catalog_permissions SET permission='create_process' WHERE org_id=$1 AND catalog_id=$2 AND user_id=$3",
    [organization, catalog, reader.user.id],
  );
  const role = (
    await admin.query(
      "SELECT access_role_id AS id FROM memberships WHERE org_id=$1 AND user_id=$2",
      [organization, reader.user.id],
    )
  ).rows[0].id as string;
  const held = await admin.query(
    "SELECT 1 FROM access_role_permissions WHERE org_id=$1 AND role_id=$2 AND permission='catalog.import'",
    [organization, role],
  );
  expect(held.rowCount).toBe(1);
  // Importing a hierarchy is for Gérer, not for Créer.
  const contributor = await importHierarchy(
    {
      requestId: randomUUID(),
      categories: [],
      nodes: [{ name: "Importé par un contributeur" }],
    },
    reader,
  );
  expect(contributor.statusCode).toBe(403);
  await admin.query(
    "UPDATE catalog_permissions SET permission='manage' WHERE org_id=$1 AND catalog_id=$2 AND user_id=$3",
    [organization, catalog, reader.user.id],
  );
  const allowed = await importHierarchy(
    {
      requestId: randomUUID(),
      categories: [],
      nodes: [{ name: "Importé par un membre" }],
    },
    reader,
  );
  expect(allowed.statusCode, allowed.body).toBe(200);
  // Without the permission, both imports are refused; drawing by hand still works.
  await admin.query(
    "DELETE FROM access_role_permissions WHERE org_id=$1 AND role_id=$2 AND permission='catalog.import'",
    [organization, role],
  );
  const refused = await importHierarchy(
    {
      requestId: randomUUID(),
      categories: [],
      nodes: [{ name: "Refusé" }],
    },
    reader,
  );
  expect(refused.statusCode).toBe(403);
  const document = await sampleDocument();
  const diagram = await request(
    reader,
    `/catalogs/${catalog}/processes/import`,
    "POST",
    { requestId: randomUUID(), name: "Refusé aussi", document },
  );
  expect(diagram.statusCode).toBe(403);
  const drawn = await request(
    reader,
    `/catalogs/${catalog}/processes`,
    "POST",
    {
      name: "Dessiné à la main",
    },
  );
  expect(drawn.statusCode, drawn.body).toBe(200);
});

it("keeps entries without a diagram out of the indicators until their diagram exists", async () => {
  const overview = async () => (await request(owner, "/overview")).json();
  const before = await overview();
  const created = await request(
    owner,
    `/catalogs/${catalog}/processes`,
    "POST",
    {
      name: "Piloter",
      diagram: false,
    },
  );
  expect(created.statusCode, created.body).toBe(200);
  const entry = created.json().id as string;
  const child = (
    await request(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Planifier",
      parentId: entry,
    })
  ).json().id as string;
  const saved = await detail();
  expect(saved.processes.find((p) => p.id === entry)?.hasDiagram).toBe(false);
  expect(saved.processes.find((p) => p.id === child)?.hasDiagram).toBe(true);
  // Only the child counts; the entry is absent from status filters and recent rows.
  const after = await overview();
  expect(after.processCount).toBe(before.processCount + 1);
  expect(after.draftCount).toBe(before.draftCount + 1);
  expect(after.recent.map((p: { id: string }) => p.id)).not.toContain(entry);
  const search = async (query: string) =>
    (await request(owner, `/processes?catalogId=${catalog}&${query}`))
      .json()
      .processes.map((p: { id: string }) => p.id);
  expect(await search("status=draft&limit=50")).not.toContain(entry);
  expect(await search("search=Piloter")).toContain(entry);
  const context = (await request(owner, `/processes/${entry}/context`)).json();
  expect(context.process.hasDiagram).toBe(false);

  // A reader without edit rights or catalog.import cannot give it a diagram.
  const readerContext = (
    await request(reader, `/processes/${entry}/context`)
  ).json();
  const byReader = await request(reader, `/processes/${entry}/diagram`, "POST");
  expect(byReader.statusCode).toBe(readerContext.editable ? 200 : 403);
  const document = await sampleDocument();
  expect(
    (
      await request(reader, `/processes/${entry}/diagram/import`, "POST", {
        document,
      })
    ).statusCode,
  ).toBe(403);
  // Another organization never reaches it.
  expect(
    (
      await request(
        outsider,
        `/processes/${entry}/diagram`,
        "POST",
        undefined,
        foreign,
      )
    ).statusCode,
  ).toBeGreaterThanOrEqual(403);

  // The diagram comes from a file: the entry keeps its name, place and children.
  if (!readerContext.editable) {
    const imported = await request(
      owner,
      `/processes/${entry}/diagram/import`,
      "POST",
      { document: { ...document, title: "Titre du fichier" } },
    );
    expect(imported.statusCode, imported.body).toBe(200);
  }
  const snapshot = (
    await request(owner, `/processes/${entry}/document`)
  ).json();
  if (!readerContext.editable) expect(snapshot.document.nodes).toHaveLength(1);
  expect(snapshot.document.title).toBe("Piloter");
  const placed = (await detail()).processes;
  expect(placed.find((p) => p.id === entry)).toMatchObject({
    name: "Piloter",
    hasDiagram: true,
    parentId: null,
  });
  expect(placed.find((p) => p.id === child)?.parentId).toBe(entry);
  expect((await overview()).processCount).toBe(before.processCount + 2);
  // Once it has a diagram, neither creation goes through again.
  expect(
    (await request(owner, `/processes/${entry}/diagram`, "POST")).statusCode,
  ).toBe(409);
  expect(
    (
      await request(owner, `/processes/${entry}/diagram/import`, "POST", {
        document,
      })
    ).statusCode,
  ).toBe(409);
  // A blank diagram for another entry opens as an empty, editable document.
  const blank = (
    await request(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Supporter",
      diagram: false,
    })
  ).json().id as string;
  expect(
    (await request(owner, `/processes/${blank}/diagram`, "POST")).statusCode,
  ).toBe(200);
  const empty = (await request(owner, `/processes/${blank}/document`)).json();
  expect(empty).toMatchObject({ revision: 0, editable: true });
  expect(empty.document.nodes).toEqual([]);
});
