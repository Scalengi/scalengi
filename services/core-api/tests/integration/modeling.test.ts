import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  addNode,
  addPartition,
  removePartition,
  connectNodes,
  connectElements,
  updateEdgeRoute,
  removeNode,
  createTransaction,
  validateDocument,
  parseTransaction,
  transactionElementIds,
} from "@scalengi/modeling/core";
import type { DiagramDocument } from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import { createRegistryFromLibraries } from "@scalengi/modeling/core";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import {
  MODELING_PACKAGE_VERSION,
  type IdentitySession,
} from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
const registry = createRegistryFromLibraries(bundledLibraries);
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl) throw new Error("Isolated PostgreSQL required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl });
const users = ["modeler", "reader", "outsider"].map((name) => ({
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
  reader = users[1]!,
  outsider = users[2]!;
const revoked = new Set<string>();
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const session = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!session || revoked.has(session.user.id))
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return session;
      },
      async relay() {
        throw new Error("Fixture has no relay");
      },
    },
  },
);
let organization: string,
  foreign: string,
  catalog: string,
  foreignCatalog: string;
const editors = new Map<string, { id: string; sequence: number }>();
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  orgId = organization,
): Promise<Awaited<ReturnType<typeof app.inject>>> {
  if (method === "POST" && path.endsWith("/document/transactions")) {
    const base = path.slice(0, -"/transactions".length),
      key = user.user.id + orgId + base;
    let editor = editors.get(key);
    if (!editor) {
      const joined = await request(
        user,
        base + "/live/sessions",
        "POST",
        {},
        orgId,
      );
      if (joined.statusCode !== 200) return joined;
      editor = { id: joined.json().sessionId, sequence: 0 };
      editors.set(key, editor);
    }
    let ids: readonly string[] = [];
    try {
      ids = transactionElementIds(parseTransaction(body));
    } catch {
      /* Invalid transactions must still reach wire validation. */
    }
    const leases = await request(
      user,
      base + "/live/" + editor.id,
      "POST",
      {
        sequence: ++editor.sequence,
        presence: { selectedElementIds: [] },
        lockIds: [...ids],
      },
      orgId,
    );
    if (leases.statusCode !== 200) return leases;
    body = {
      sessionId: editor.id,
      locks: leases
        .json()
        .locks.filter((l: { token?: string }) => l.token)
        .map((l: { elementId: string; token: string }) => ({
          elementId: l.elementId,
          token: l.token,
        })),
      transaction: body,
    };
  }
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(orgId ? { "x-organization-id": orgId } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function createProcessFixture(
  user = owner,
  cat = catalog,
  orgId = organization,
): Promise<string> {
  const response = await request(
    user,
    `/catalogs/${cat}/processes`,
    "POST",
    // Readers do not see Brouillon entries.
    {
      name: "Schéma de recette",
      ...(user === owner ? { status: "active" } : {}),
    },
    orgId,
  );
  expect(response.statusCode).toBe(200);
  return response.json().id as string;
}
async function snapshot(id: string) {
  const response = await request(owner, `/processes/${id}/document`);
  expect(response.statusCode).toBe(200);
  const body = response.json();
  return { ...body, document: validateDocument(body.document, registry) };
}
function tx(before: DiagramDocument, after: DiagramDocument, revision: number) {
  return createTransaction(before, after, {
    id: randomUUID(),
    baseRevision: revision,
  })!;
}
async function post(id: string, transaction: unknown) {
  return request(
    owner,
    `/processes/${id}/document/transactions`,
    "POST",
    transaction,
  );
}
beforeAll(async () => {
  await database.ready();
  for (const u of users)
    expect((await request(u, "/workspace")).statusCode).toBe(200);
  organization = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Modeling recette",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Modeling étranger",
    })
  ).json().id;
  expect(
    (
      await request(owner, "/organization/modeling-guidance", "PUT", {
        bpmn: true,
        archimate: true,
        grafcet: true,
        uml: true,
      })
    ).statusCode,
  ).toBe(200);
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Modeling" })
  ).json().id;
  foreignCatalog = (
    await request(outsider, "/catalogs", "POST", { name: "Étranger" }, foreign)
  ).json().id;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: reader.user.email,
        role: "member",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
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
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [[organization, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});
it("reads an empty document without writing and persists native order, styles, properties and connections", async () => {
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  expect(initial).toMatchObject({ revision: 0, editable: true });
  // A new diagram has its (empty) document row from creation, which tells
  // it apart from a catalogue entry without a diagram; reading it writes nothing.
  expect(
    (
      await admin.query("SELECT revision FROM modeling_documents WHERE id=$1", [
        id,
      ])
    ).rows,
  ).toEqual([{ revision: "0" }]);
  let document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 300, y: 120 },
    "Acheter",
  );
  document = addNode(
    document,
    registry,
    "core:decision",
    { x: 640, y: 120 },
    "Valider",
  );
  document.nodes[0]!.id = "occurrence/non-uuid";
  document.nodes[0]!.properties = {
    application: "ERP",
    duration: 12,
    enabled: true,
  };
  document.nodes[0]!.style = { fill: "#aabbcc", bold: true };
  document = connectNodes(
    document,
    document.nodes[0]!.id,
    document.nodes[1]!.id,
  );
  const result = await post(id, tx(initial.document, document, 0));
  expect(result.statusCode).toBe(200);
  expect((await snapshot(id)).document).toEqual(document);
  const rows = await admin.query(
    "SELECT kind,type,source_id,target_id,properties FROM modeling_elements WHERE org_id=$1 AND document_id=$2",
    [organization, id],
  );
  expect(rows.rowCount).toBe(3);
  expect(rows.rows.find((r) => r.kind === "edge")).toMatchObject({
    source_id: "occurrence/non-uuid",
    target_id: document.nodes[1]!.id,
  });
  const projection = await request(
    owner,
    `/processes/${id}/document/elements?type=core:activity&propertyKey=application&propertyValue=ERP`,
  );
  expect(projection.statusCode).toBe(200);
  const typed = await request(
    owner,
    `/processes/${id}/document/elements?propertyKey=enabled&propertyValue=true&propertyType=boolean`,
  );
  expect(typed.json().elements).toHaveLength(1);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/document/elements?propertyKey=duration&propertyValue=12&propertyType=number`,
      )
    ).json().elements,
  ).toHaveLength(1);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/document/elements?propertyKey=duration&propertyValue=NaN&propertyType=number`,
      )
    ).statusCode,
  ).toBe(400);
  expect(projection.json().elements.map((e: { id: string }) => e.id)).toEqual([
    "occurrence/non-uuid",
  ]);
  const neighbors = await request(
    owner,
    `/processes/${id}/document/elements/${encodeURIComponent("occurrence/non-uuid")}/neighborhood`,
  );
  expect(neighbors.statusCode).toBe(200);
  expect(neighbors.json().neighbors[0].id).toBe(document.nodes[1]!.id);
  expect(
    (await request(reader, `/processes/${id}/document`)).json().editable,
  ).toBe(false);
  expect(
    (
      await request(
        reader,
        `/processes/${id}/document/transactions`,
        "POST",
        tx(document, { ...document, title: "Interdit" }, 1),
      )
    ).statusCode,
  ).toBe(403);
});
it("persists precise link ends and bend points, then clears them back to floating links", async () => {
  // Modeling alpha.21: optional route fields survive the element table.
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  let document = addNode(initial.document, registry, "core:activity", {
    x: 0,
    y: 0,
  });
  document = addNode(document, registry, "core:activity", { x: 400, y: 200 });
  document = connectElements(document, {
    sourceNodeId: document.nodes[0]!.id,
    targetNodeId: document.nodes[1]!.id,
    sourceAnchor: { x: 1, y: 0.25 },
  });
  expect((await post(id, tx(initial.document, document, 0))).statusCode).toBe(
    200,
  );
  const bent = updateEdgeRoute(document, document.edges[0]!.id, {
    waypoints: [
      { x: 320, y: 25 },
      { x: 320, y: 250 },
    ],
    targetAnchor: { x: 0, y: 0.5 },
  });
  expect((await post(id, tx(document, bent, 1))).statusCode).toBe(200);
  expect((await snapshot(id)).document).toEqual(bent);
  const row = await admin.query(
    "SELECT source_anchor,target_anchor,waypoints FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND kind='edge'",
    [organization, id],
  );
  expect(row.rows[0]).toEqual({
    source_anchor: { x: 1, y: 0.25 },
    target_anchor: { x: 0, y: 0.5 },
    waypoints: [
      { x: 320, y: 25 },
      { x: 320, y: 250 },
    ],
  });
  const floating = updateEdgeRoute(bent, bent.edges[0]!.id, {
    waypoints: null,
    sourceAnchor: null,
    targetAnchor: null,
  });
  expect((await post(id, tx(bent, floating, 2))).statusCode).toBe(200);
  const cleared = (await snapshot(id)).document.edges[0]!;
  expect(cleared.sourceAnchor).toBeUndefined();
  expect(cleared.waypoints).toBeUndefined();
  const refused = structuredClone(floating);
  refused.edges[0]!.targetAnchor = { x: 2, y: 0 };
  expect((await post(id, tx(floating, refused, 3))).statusCode).toBe(400);
});
it("persists boundary events attached to their activity, and removes them with it", async () => {
  // Modeling alpha.23: attachedToId survives the element table.
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  let document = addNode(initial.document, registry, "bpmn:task", {
    x: 0,
    y: 0,
  });
  const task = document.nodes[0]!;
  // Dropped with its centre on the bottom edge, the timer attaches.
  document = addNode(document, registry, "bpmn:catch-timer", {
    x: task.size.width / 2 - 18,
    y: task.size.height - 18,
  });
  const event = document.nodes[1]!;
  expect(event.attachedToId).toBe(task.id);
  expect(event.shapeId).toBe("bpmn:boundary-timer");
  expect((await post(id, tx(initial.document, document, 0))).statusCode).toBe(
    200,
  );
  expect((await snapshot(id)).document).toEqual(document);
  const row = await admin.query(
    "SELECT attached_to_id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND id=$3",
    [organization, id, event.id],
  );
  expect(row.rows[0]).toEqual({ attached_to_id: task.id });
  // A host that does not accept attachments is refused by the API.
  const wrong = structuredClone(document);
  wrong.nodes[1]!.attachedToId = wrong.nodes[1]!.id;
  expect((await post(id, tx(document, wrong, 1))).statusCode).toBe(400);
  const removed = removeNode(document, task.id);
  expect(removed.nodes).toHaveLength(0);
  expect((await post(id, tx(document, removed, 1))).statusCode).toBe(200);
  expect((await snapshot(id)).document.nodes).toHaveLength(0);
});
it("deduplicates lost ACK retries, rejects changed payload reuse and returns coherent resume receipts", async () => {
  const id = await createProcessFixture(),
    initial = await snapshot(id);
  const document = addNode(initial.document, registry, "core:activity", {
    x: 10,
    y: 10,
  });
  const command = tx(initial.document, document, 0);
  const first = await post(id, command);
  expect(first.statusCode).toBe(200);
  expect((await post(id, command)).json()).toEqual(first.json());
  expect((await snapshot(id)).revision).toBe(1);
  const changed = structuredClone(command);
  changed.baseRevision = 1;
  expect((await post(id, changed)).statusCode).toBe(409);
  const unseen = randomUUID();
  const resume = await request(
    owner,
    `/processes/${id}/document/resume`,
    "POST",
    { ids: [command.id, unseen] },
  );
  expect(resume.statusCode).toBe(200);
  expect(resume.json().resolutions).toEqual([
    { id: command.id, status: "accepted" },
    { id: unseen, status: "unseen" },
  ]);
  expect(resume.json().snapshot.revision).toBe(1);
  expect(
    (
      await admin.query("SELECT * FROM modeling_commits WHERE document_id=$1", [
        id,
      ])
    ).rowCount,
  ).toBe(1);
});
it("merges independent stale fields, rejects same-field conflicts and orders commits across simultaneous clients", async () => {
  const id = await createProcessFixture(),
    initial = await snapshot(id);
  const document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 10, y: 10 },
    "Initial",
  );
  expect((await post(id, tx(initial.document, document, 0))).statusCode).toBe(
    200,
  );
  const a = structuredClone(document),
    b = structuredClone(document);
  a.nodes[0]!.label = "Alice";
  b.nodes[0]!.position = { x: 80, y: 90 };
  const responses = await Promise.all([
    post(id, tx(document, a, 1)),
    post(id, tx(document, b, 1)),
  ]);
  expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
  const current = await snapshot(id);
  expect(current.revision).toBe(3);
  expect(current.document.nodes[0]).toMatchObject({
    label: "Alice",
    position: { x: 80, y: 90 },
  });
  const bad = structuredClone(document);
  bad.nodes[0]!.label = "Bob";
  expect((await post(id, tx(document, bad, 1))).statusCode).toBe(409);
  expect((await snapshot(id)).revision).toBe(3);
  const journal = await request(
    owner,
    `/processes/${id}/document/commits?after=0`,
  );
  expect(
    journal.json().commits.map((c: { revision: number }) => c.revision),
  ).toEqual([1, 2, 3]);
});
it("rejects malformed documents, orphan links, unsafe paths and future revisions without partial persistence", async () => {
  const id = await createProcessFixture(),
    initial = await snapshot(id);
  const next = addNode(initial.document, registry, "core:activity", {
    x: 0,
    y: 0,
  });
  next.edges = [
    ...next.edges,
    {
      id: "orphan",
      sourceNodeId: next.nodes[0]!.id,
      targetNodeId: "missing",
      kind: "flow",
      label: "",
      properties: {},
    },
  ];
  expect((await post(id, tx(initial.document, next, 0))).statusCode).toBe(400);
  expect((await snapshot(id)).revision).toBe(0);
  expect(
    (
      await admin.query(
        "SELECT * FROM modeling_elements WHERE document_id=$1",
        [id],
      )
    ).rowCount,
  ).toBe(0);
  expect(
    (
      await admin.query("SELECT * FROM modeling_commits WHERE document_id=$1", [
        id,
      ])
    ).rowCount,
  ).toBe(0);
  const valid = tx(
    initial.document,
    addNode(initial.document, registry, "core:activity", { x: 0, y: 0 }),
    0,
  );
  expect((await post(id, { ...valid, baseRevision: 100 })).statusCode).toBe(
    409,
  );
  expect(
    (
      await post(id, {
        ...valid,
        mutations: [
          {
            type: "set",
            kind: "node",
            id: "x",
            path: ["properties", "__proto__"],
            before: { exists: false },
            after: { exists: true, value: "unsafe" },
          },
        ],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await post(id, { ...valid, documentId: randomUUID() })).statusCode,
  ).toBe(400);
  const unknown = structuredClone(valid);
  const addition = unknown.mutations[0];
  if (addition?.type === "add" && "shapeId" in addition.element)
    addition.element.shapeId = "unknown:shape";
  expect((await post(id, unknown)).statusCode).toBe(400);
  expect((await post(id, valid)).statusCode).toBe(200);
  const native = (await snapshot(id)).document;
  await expect(
    database.transaction(owner.user.id, organization, (sql) =>
      sql.query(
        "INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,label,source_id,target_id,properties) VALUES($1,$2,'foreign-edge',0,'edge','flow','',$3,'foreign-node','{}')",
        [organization, id, native.nodes[0]!.id],
      ),
    ),
  ).rejects.toMatchObject({ code: "23503" });
  expect(
    (
      await admin.query(
        "SELECT id FROM modeling_elements WHERE document_id=$1 AND id='foreign-edge'",
        [id],
      )
    ).rowCount,
  ).toBe(0);
});
it("isolates equal occurrence IDs across documents/tenants and denies foreign reads, queries, commits and receipts", async () => {
  const id = await createProcessFixture(),
    other = await createProcessFixture(),
    foreignId = await createProcessFixture(outsider, foreignCatalog, foreign);
  for (const docId of [id, other]) {
    const initial = await snapshot(docId);
    const doc = addNode(
      initial.document,
      registry,
      "core:activity",
      { x: 10, y: 10 },
      docId,
    );
    doc.nodes[0]!.id = "shared-local-id";
    expect((await post(docId, tx(initial.document, doc, 0))).statusCode).toBe(
      200,
    );
  }
  const foreignState = (
    await request(
      outsider,
      `/processes/${foreignId}/document`,
      "GET",
      undefined,
      foreign,
    )
  ).json();
  const foreignDoc = addNode(
    foreignState.document,
    registry,
    "core:activity",
    { x: 0, y: 0 },
    "foreign",
  );
  foreignDoc.nodes[0]!.id = "shared-local-id";
  expect(
    (
      await request(
        outsider,
        `/processes/${foreignId}/document/transactions`,
        "POST",
        tx(foreignState.document, foreignDoc, 0),
        foreign,
      )
    ).statusCode,
  ).toBe(200);
  expect((await snapshot(id)).document.nodes[0]!.label).toBe(id);
  for (const suffix of [
    "",
    "/elements",
    "/commits",
    "/elements/shared-local-id/neighborhood",
  ])
    expect(
      (
        await request(
          outsider,
          `/processes/${id}/document${suffix}`,
          "GET",
          undefined,
          foreign,
        )
      ).statusCode,
    ).toBe(404);
  expect(
    (
      await request(
        outsider,
        `/processes/${id}/document/resume`,
        "POST",
        { ids: [] },
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  await database.transaction(owner.user.id, foreign, async (sql) =>
    expect(
      (
        await sql.query(
          "SELECT * FROM modeling_elements WHERE document_id=$1",
          [id],
        )
      ).rowCount,
    ).toBe(0),
  );
});
it("removes a populated lane atomically while preserving child IDs and connections", async () => {
  const id = await createProcessFixture(),
    initial = await snapshot(id);
  let doc = addNode(
    initial.document,
    registry,
    "bpmn:pool",
    { x: 0, y: 0 },
    "Pool",
  );
  const pool = doc.nodes[0]!.id;
  doc = addNode(doc, registry, "bpmn:task", { x: 104, y: 40 }, "A");
  const child = doc.nodes.at(-1)!.id;
  doc = addPartition(doc, registry, pool);
  const lane = doc.nodes.at(-1)!.id;
  doc = addPartition(doc, registry, pool);
  expect((await post(id, tx(initial.document, doc, 0))).statusCode).toBe(200);
  const next = removePartition(doc, registry, lane);
  expect((await post(id, tx(doc, next, 1))).statusCode).toBe(200);
  expect((await snapshot(id)).document).toEqual(next);
  expect(next.nodes.find((n) => n.id === child)).toBeDefined();
  const children = await request(
    owner,
    `/processes/${id}/document/elements?parentId=${next.nodes.find((n) => n.id === child)!.parentId}`,
  );
  expect(children.json().elements.map((e: { id: string }) => e.id)).toContain(
    child,
  );
  expect(
    (
      await admin.query(
        "SELECT id FROM modeling_elements WHERE document_id=$1 AND id=$2",
        [id, lane],
      )
    ).rowCount,
  ).toBe(0);
});
it("preserves reviewed producer versions and rejects unknown document versions or libraries", async () => {
  const id = await createProcessFixture(),
    initial = await snapshot(id);
  expect(initial.packageVersion).toBe(MODELING_PACKAGE_VERSION);
  let document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Conservé",
  );
  document = addNode(document, registry, "core:decision", { x: 300, y: 20 });
  document = connectNodes(
    document,
    document.nodes[0]!.id,
    document.nodes[1]!.id,
  );
  const first = tx(initial.document, document, 0);
  expect((await post(id, first)).statusCode).toBe(200);
  const libraries = (await snapshot(id)).libraries;
  for (const version of [
    "0.1.0-alpha.2",
    "0.1.0-alpha.3",
    "0.1.0-alpha.4",
    "0.1.0-alpha.5",
    "0.1.0-alpha.6",
    "0.1.0-alpha.7",
    "0.1.0-alpha.8",
    "0.1.0-alpha.10",
    "0.1.0-alpha.11",
    "0.1.0-alpha.12",
    MODELING_PACKAGE_VERSION,
  ]) {
    await admin.query(
      "UPDATE modeling_documents SET package_version=$1 WHERE org_id=$2 AND id=$3",
      [version, organization, id],
    );
    const read = await request(reader, `/processes/${id}/document`);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      revision: 1,
      document,
      editable: false,
      packageVersion: version,
    });
    const resumed = await request(
      reader,
      `/processes/${id}/document/resume`,
      "POST",
      { ids: [first.id] },
    );
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().resolutions).toEqual([
      { id: first.id, status: "accepted" },
    ]);
  }
  await admin.query(
    "UPDATE modeling_documents SET package_version=$1 WHERE org_id=$2 AND id=$3",
    ["0.1.0-alpha.2", organization, id],
  );
  const next = structuredClone(document);
  next.nodes[0]!.label = "Modifié sans migration";
  expect((await post(id, tx(document, next, 1))).statusCode).toBe(200);
  expect(await snapshot(id)).toMatchObject({
    revision: 2,
    document: next,
    packageVersion: "0.1.0-alpha.2",
  });
  expect(
    (
      await admin.query(
        "SELECT package_version,revision FROM modeling_documents WHERE org_id=$1 AND id=$2",
        [organization, id],
      )
    ).rows[0],
  ).toEqual({ package_version: "0.1.0-alpha.2", revision: "2" });
  const occurrences = await admin.query(
    "SELECT id,source_id,target_id FROM modeling_elements WHERE org_id=$1 AND document_id=$2 ORDER BY kind DESC,ordinal",
    [organization, id],
  );
  expect(occurrences.rows).toEqual([
    ...next.nodes.map(({ id }) => ({ id, source_id: null, target_id: null })),
    {
      id: next.edges[0]!.id,
      source_id: next.nodes[0]!.id,
      target_id: next.nodes[1]!.id,
    },
  ]);
  await admin.query(
    "UPDATE modeling_documents SET package_version=$1 WHERE org_id=$2 AND id=$3",
    ["0.1.0-alpha.9", organization, id],
  );
  const future = await request(reader, `/processes/${id}/document`);
  expect(future.statusCode).toBe(409);
  expect(future.json().error).toBe("MODELING_VERSION_INCOMPATIBLE");
  await admin.query(
    "UPDATE modeling_documents SET package_version=$1,libraries='[]'::jsonb WHERE org_id=$2 AND id=$3",
    ["0.1.0-alpha.2", organization, id],
  );
  expect((await request(reader, `/processes/${id}/document`)).statusCode).toBe(
    409,
  );
  await admin.query(
    "UPDATE modeling_documents SET libraries=$1::jsonb WHERE org_id=$2 AND id=$3",
    [JSON.stringify(libraries), organization, id],
  );
  expect((await snapshot(id)).document).toEqual(next);
});
it("rechecks catalog grants and sessions for subsequent commands and journal reads", async () => {
  const id = await createProcessFixture();
  // A reader follows the live stream, never the transaction history.
  expect(
    (await request(reader, `/processes/${id}/document/commits`)).statusCode,
  ).toBe(403);
  expect((await request(reader, `/processes/${id}/document`)).statusCode).toBe(
    200,
  );
  const permissions = (await request(owner, `/catalogs/${catalog}`)).json()
    .permissions;
  const grant = permissions.find(
    (p: { userId: string }) => p.userId === reader.user.id,
  );
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/permissions/${grant.id}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(reader, `/processes/${id}/document/commits`)).statusCode,
  ).toBe(403);
  revoked.add(owner.user.id);
  expect((await request(owner, `/processes/${id}/document`)).statusCode).toBe(
    401,
  );
  revoked.delete(owner.user.id);
});
it("serves and queries 1000 structured occurrences within the local smoke budget", async () => {
  const id = await createProcessFixture(),
    initial = await snapshot(id);
  const doc = structuredClone(initial.document);
  for (let i = 0; i < 1000; i++)
    doc.nodes.push({
      id: `n-${i}`,
      shapeId: "core:activity",
      label: `Activité ${i}`,
      position: { x: i, y: 0 },
      size: { width: 140, height: 60 },
      properties: { application: i % 2 ? "ERP" : "CRM" },
    });
  const started = performance.now();
  expect((await post(id, tx(initial.document, doc, 0))).statusCode).toBe(200);
  expect(performance.now() - started).toBeLessThan(5000);
  const readStarted = performance.now();
  expect((await snapshot(id)).document).toEqual(doc);
  const first = (
    await request(
      owner,
      `/processes/${id}/document/elements?limit=100&propertyKey=application&propertyValue=ERP`,
    )
  ).json();
  expect(first.elements).toHaveLength(100);
  expect(first.next).toBeTruthy();
  const second = (
    await request(
      owner,
      `/processes/${id}/document/elements?limit=100&propertyKey=application&propertyValue=ERP&after=${first.next}`,
    )
  ).json();
  expect(
    second.elements.every(
      (e: { id: string }) =>
        !first.elements.some((p: { id: string }) => p.id === e.id),
    ),
  ).toBe(true);
  expect(performance.now() - readStarted).toBeLessThan(2000);
  console.info(
    `Modeling 1000 occurrences: ${Math.round(performance.now() - started)}ms (local smoke)`,
  );
}, 10000);

it("shares one process with direct view/edit grants without leaking siblings, and revokes every document surface", async () => {
  const privateCatalog = (
    await request(owner, "/catalogs", "POST", { name: "Partage isolé" })
  ).json().id;
  const first = await createProcessFixture(owner, privateCatalog),
    second = await createProcessFixture(owner, privateCatalog);
  const path = `/processes/${first}`;
  expect((await request(reader, path + "/document")).statusCode).toBe(403);
  expect(
    (
      await request(owner, path + "/permissions", "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
  const context = await request(reader, path + "/context");
  expect(context.statusCode).toBe(200);
  expect(context.json().editable).toBe(false);
  expect(context.json().manageable).toBe(false);
  expect(
    (await request(reader, `/processes/${second}/document`)).statusCode,
  ).toBe(403);
  const detail = (await request(reader, `/catalogs/${privateCatalog}`)).json();
  expect(detail.catalog.processCount).toBe(1);
  expect(detail.processes.map((p: { id: string }) => p.id)).toEqual([first]);
  expect(
    (await request(reader, `/processes?catalogId=${privateCatalog}`)).json()
      .total,
  ).toBe(1);
  expect((await request(reader, path + "/subjects")).statusCode).toBe(403);
  expect(
    (
      await request(reader, path + "/permissions", "POST", {
        userId: owner.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(owner, path + "/permissions", "POST", {
        userId: reader.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  const initial = await snapshot(first),
    next = addNode(initial.document, registry, "core:activity", {
      x: 10,
      y: 10,
    });
  expect(
    (
      await request(
        reader,
        path + "/document/transactions",
        "POST",
        tx(initial.document, next, 0),
      )
    ).statusCode,
  ).toBe(200);
  const editable = (await request(reader, path + "/context")).json();
  expect(editable.editable).toBe(true);
  expect(editable.manageable).toBe(false);
  expect(
    (
      await request(
        reader,
        `/catalogs/${privateCatalog}/processes/${first}`,
        "PUT",
        {
          version: editable.process.version,
          name: "Modifié par éditeur",
          status: "review",
        },
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        reader,
        `/catalogs/${privateCatalog}/processes/${first}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(403);
  const permission = (await request(owner, path + "/permissions")).json()
    .permissions[0];
  expect(
    (await request(owner, path + `/permissions/${permission.id}`, "DELETE"))
      .statusCode,
  ).toBe(200);
  for (const suffix of [
    "/context",
    "/document",
    "/document/commits",
    "/document/elements",
  ])
    expect((await request(reader, path + suffix)).statusCode).toBe(403);
  expect(
    (await request(reader, `/catalogs/${privateCatalog}`)).statusCode,
  ).toBe(403);
  expect(
    (await request(reader, path + "/document/resume", "POST", { ids: [] }))
      .statusCode,
  ).toBe(403);
  expect(
    (await request(outsider, path + "/document", "GET", undefined, foreign))
      .statusCode,
  ).toBe(404);
});

it("supports process grants through tenant roles and rejects foreign subjects and malformed XOR", async () => {
  const c = (
    await request(owner, "/catalogs", "POST", { name: "Fonction de recette" })
  ).json().id;
  const id = await createProcessFixture(owner, c),
    path = `/processes/${id}`;
  const role = (
    await request(owner, "/roles", "POST", { name: "Modélisateur" })
  ).json().id;
  expect(
    (
      await request(owner, path + "/permissions", "POST", {
        roleId: role,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  expect((await request(reader, path + "/document")).statusCode).toBe(403);
  expect(
    (
      await request(owner, `/members/${reader.user.id}`, "PUT", {
        role: "member",
        roleIds: [role],
      })
    ).statusCode,
  ).toBe(200);
  expect((await request(reader, path + "/context")).json().editable).toBe(true);
  expect(
    (
      await request(owner, path + "/permissions", "POST", {
        userId: outsider.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(owner, path + "/permissions", "POST", {
        userId: reader.user.id,
        roleId: role,
        permission: "view",
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(owner, `/members/${reader.user.id}`, "PUT", {
        role: "member",
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  expect((await request(reader, path + "/document")).statusCode).toBe(403);
});

it("imports atomically and idempotently and enforces catalogue families without invalidating existing shapes", async () => {
  const c = (
    await request(owner, "/catalogs", "POST", {
      name: "Import natif",
      libraryKeys: ["diagram"],
    })
  ).json().id;
  const sourceId = await createProcessFixture(owner, c),
    initial = await snapshot(sourceId);
  const source = addNode(initial.document, registry, "core:activity", {
    x: 30,
    y: 40,
  });
  const payload = {
    requestId: randomUUID(),
    name: "Import confirmé",
    document: source,
  };
  const imported = await request(
    owner,
    `/catalogs/${c}/processes/import`,
    "POST",
    payload,
  );
  expect(imported.statusCode, imported.body).toBe(200);
  const id = imported.json().id;
  expect(id).not.toBe(sourceId);
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/import`, "POST", payload)
    ).json().id,
  ).toBe(id);
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/import`, "POST", {
        ...payload,
        name: "Autre nom",
      })
    ).statusCode,
  ).toBe(409);
  expect((await snapshot(id)).document.nodes).toEqual(source.nodes);
  expect((await snapshot(id)).revision).toBe(1);
  expect((await snapshot(sourceId)).revision).toBe(0);
  const before = (await request(owner, `/catalogs/${c}`)).json();
  const corrupt = {
    ...source,
    edges: [
      {
        id: "corrupt",
        kind: "flow",
        sourceNodeId: "missing",
        targetNodeId: "missing",
        label: "",
        properties: {},
      },
    ],
  };
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/import`, "POST", {
        ...payload,
        requestId: randomUUID(),
        document: corrupt,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, `/catalogs/${c}`)).json().catalog.processCount,
  ).toBe(before.catalog.processCount);
  expect(
    (
      await request(owner, `/catalogs/${c}`, "PUT", {
        version: before.catalog.version,
        name: before.catalog.name,
        libraryKeys: ["bpmn"],
      })
    ).statusCode,
  ).toBe(200);
  const context = (await request(owner, `/processes/${id}/context`)).json();
  expect(context.paletteLibraryIds).toEqual(["bpmn"]);
  const existing = await snapshot(id),
    moved = {
      ...existing.document,
      nodes: existing.document.nodes.map(
        (n: DiagramDocument["nodes"][number]) => ({
          ...n,
          position: { x: 60, y: 60 },
        }),
      ),
    };
  expect(
    (await post(id, tx(existing.document, moved, existing.revision)))
      .statusCode,
  ).toBe(200);
  const current = await snapshot(id),
    forbidden = addNode(current.document, registry, "core:activity", {
      x: 100,
      y: 100,
    });
  expect(
    (await post(id, tx(current.document, forbidden, current.revision)))
      .statusCode,
  ).toBe(403);
  expect((await snapshot(id)).revision).toBe(current.revision);
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/import`, "POST", {
        ...payload,
        requestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(reader, `/catalogs/${c}/processes/import`, "POST", {
        ...payload,
        requestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(403);
});

it("filters process shares before totals and pagination in a 1000-process catalogue", async () => {
  const c = (
    await request(owner, "/catalogs", "POST", { name: "Volume partage" })
  ).json().id;
  const id = await createProcessFixture(owner, c);
  await admin.query(
    "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) SELECT $1,$2,gen_random_uuid(),$3,'Privé '||n,'draft' FROM generate_series(1,999) n",
    [organization, c, owner.user.id],
  );
  expect(
    (
      await request(owner, `/processes/${id}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
  const started = performance.now();
  const response = await request(reader, `/processes?catalogId=${c}&limit=1`);
  expect(response.statusCode).toBe(200);
  expect(response.json().total).toBe(1);
  expect(response.json().processes.map((p: { id: string }) => p.id)).toEqual([
    id,
  ]);
  expect(
    (await request(reader, `/processes?catalogId=${c}&page=2&limit=1`)).json()
      .processes,
  ).toEqual([]);
  const detail = await request(reader, `/catalogs/${c}`);
  expect(detail.json().catalog.processCount).toBe(1);
  expect(detail.json().processes).toHaveLength(1);
  // Three requests over 1000 diagrams: about 2.5 s on a laptop with a debug build,
  // three to five times that on a shared CI runner. The bound catches a regression to a
  // per-row cost, not runner speed.
  expect(performance.now() - started).toBeLessThan(20000);
}, 60000);

it("refuses imports without CSRF and bounds the HTTP body before creating resources", async () => {
  const c = (
    await request(owner, "/catalogs", "POST", { name: "Import borné" })
  ).json().id;
  const url = `/api/v1/catalogs/${c}/processes/import`;
  const denied = await app.inject({
    url,
    method: "POST",
    headers: {
      cookie: `scalengi_session=${owner.user.id}`,
      origin,
      "x-organization-id": organization,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      requestId: randomUUID(),
      name: "Refusé",
      document: {},
    }),
  });
  expect(denied.statusCode).toBe(403);
  // The server may answer 413 and close before the client has written the whole
  // body: the client then sees the connection reset, which is the same refusal.
  const status = await app
    .inject({
      url,
      method: "POST",
      headers: {
        cookie: `scalengi_session=${owner.user.id}`,
        origin,
        "x-csrf-token": owner.csrfToken,
        "x-organization-id": organization,
        "content-type": "application/json",
      },
      payload: '"' + "x".repeat(5_100_001) + '"',
    })
    .then(
      (response) => response.statusCode,
      (error: unknown) => {
        const cause = (error as { cause?: { code?: string } }).cause;
        if (cause?.code === "ECONNRESET" || cause?.code === "EPIPE") return 413;
        throw error;
      },
    );
  expect(status).toBe(413);
  expect(
    (await request(owner, `/catalogs/${c}`)).json().catalog.processCount,
  ).toBe(0);
});

it("keeps legacy manifests readable and declares new packs only when they are used", async () => {
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  const legacy = initial.libraries.filter((library: { id: string }) =>
    ["core", "flowchart", "bpmn", "archimate"].includes(library.id),
  );
  const before = addNode(initial.document, registry, "core:activity", {
    x: 0,
    y: 0,
  });
  expect((await post(id, tx(initial.document, before, 0))).statusCode).toBe(
    200,
  );
  await admin.query(
    "UPDATE modeling_documents SET package_version=$1,libraries=$2::jsonb WHERE org_id=$3 AND id=$4",
    ["0.1.0-alpha.2", JSON.stringify(legacy), organization, id],
  );
  expect((await snapshot(id)).libraries).toEqual(legacy);
  const after = addNode(before, registry, "organization:unit", {
    x: 300,
    y: 0,
  });
  expect((await post(id, tx(before, after, 1))).statusCode).toBe(200);
  const saved = await snapshot(id);
  expect(saved.packageVersion).toBe("0.1.0-alpha.2");
  expect(saved.document).toEqual(after);
  expect(saved.libraries).toEqual([
    ...legacy,
    { id: "organization", version: "0.1.0" },
  ]);
});

it("validates pack relations on the server and preserves revisions on a rejected cycle", async () => {
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  let document = addNode(initial.document, registry, "organization:unit", {
    x: 0,
    y: 0,
  });
  document = addNode(document, registry, "organization:unit", { x: 300, y: 0 });
  document = connectNodes(
    document,
    document.nodes[0]!.id,
    document.nodes[1]!.id,
  );
  expect((await post(id, tx(initial.document, document, 0))).statusCode).toBe(
    200,
  );
  const cyclic = connectNodes(
    document,
    document.nodes[1]!.id,
    document.nodes[0]!.id,
  );
  expect((await post(id, tx(document, cyclic, 1))).statusCode).toBe(400);
  expect((await snapshot(id)).revision).toBe(1);
  expect((await snapshot(id)).document).toEqual(document);
});

it("moving objects writes one coalesced event, adding or removing an element writes its own", async () => {
  const id = await createProcessFixture();
  const events = async () =>
    (
      await admin.query(
        "SELECT action,actor_id,details FROM audit_events WHERE org_id=$1 AND resource_id=$2 AND action LIKE 'document.%' ORDER BY id",
        [organization, id],
      )
    ).rows as {
      action: string;
      actor_id: string;
      details: Record<string, unknown>;
    }[];
  const initial = await snapshot(id);
  const added = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 100, y: 100 },
    "Commander",
  );
  expect((await post(id, tx(initial.document, added, 0))).statusCode).toBe(200);
  expect(await events()).toEqual([
    {
      action: "document.elements.updated",
      actor_id: owner.user.id,
      details: { revision: 1, elementsAdded: 1, elementsRemoved: 0 },
    },
  ]);
  // Twenty frames of a drag: geometry only, one event for the window.
  let document = added;
  for (let frame = 1; frame <= 20; frame++) {
    const moved = structuredClone(document);
    moved.nodes[0]!.position = { x: 100 + frame * 5, y: 100 + frame };
    expect((await post(id, tx(document, moved, frame))).statusCode).toBe(200);
    document = moved;
  }
  const resized = structuredClone(document);
  resized.nodes[0]!.size = { width: 200, height: 90 };
  resized.nodes[0]!.style = { fill: "#ddeeff" };
  expect((await post(id, tx(document, resized, 21))).statusCode).toBe(200);
  document = resized;
  expect((await events()).map((e) => e.action)).toEqual([
    "document.elements.updated",
    "document.edited",
  ]);
  expect((await events())[1]!.details).toEqual({
    revision: 2,
    windowMinutes: 15,
  });
  // Once the window is over, the next edit writes a new event. The trail stays
  // append-only: the test ages the event as the migrator, the server never updates it.
  await admin.query(
    "UPDATE audit_events SET created_at=created_at-interval '16 minutes' WHERE org_id=$1 AND resource_id=$2 AND action='document.edited'",
    [organization, id],
  );
  const relabeled = structuredClone(document);
  relabeled.nodes[0]!.label = "Commander les pièces";
  expect((await post(id, tx(document, relabeled, 22))).statusCode).toBe(200);
  document = relabeled;
  const renamed = structuredClone(document);
  renamed.title = "Achats renommés";
  expect((await post(id, tx(document, renamed, 23))).statusCode).toBe(200);
  document = renamed;
  const removed = removeNode(document, document.nodes[0]!.id);
  expect((await post(id, tx(document, removed, 24))).statusCode).toBe(200);
  const trail = await events();
  expect(trail.map((e) => e.action)).toEqual([
    "document.elements.updated",
    "document.edited",
    "document.edited",
    "document.renamed",
    "document.elements.updated",
  ]);
  expect(trail[3]!.details).toMatchObject({
    revision: 24,
    after: "Achats renommés",
  });
  expect(trail[4]!.details).toEqual({
    revision: 25,
    elementsAdded: 0,
    elementsRemoved: 1,
  });
  expect(trail.some((e) => e.action === "document.committed")).toBe(false);
});
