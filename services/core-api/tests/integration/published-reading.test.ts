// What each
// person reads. A reader (Voir) reads the published version, frozen; Brouillon entries
// and entries never published under a circuit stay hidden from them; writers read the
// work in progress and learn that it changed since the publication; the hierarchy
// numbers come from the whole hierarchy; the feed carries the publication.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  validateDocument,
} from "@scalengi/modeling/core";
import type { DiagramDocument } from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
import { circuitBody } from "../support/validation.js";
const registry = createRegistryFromLibraries(bundledLibraries);
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "reader", "validator"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `pubread-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C2b ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, reader, validator] = users as [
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
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "";
let catalog = "";
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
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
  expect(response.statusCode, `${path}: ${response.body}`).toBe(200);
  return response.json();
}
async function entry(name: string, extra: Record<string, unknown> = {}) {
  return (
    await ok(owner, `/catalogs/${catalog}/processes`, "POST", {
      name,
      ...extra,
    })
  ).id as string;
}
async function draw(id: string, label: string) {
  const before = await ok(owner, `/processes/${id}/document`);
  const document: DiagramDocument = validateDocument(before.document, registry);
  const after = addNode(
    document,
    registry,
    "core:activity",
    { x: 40 + document.nodes.length * 160, y: 40 },
    label,
  );
  const { sessionId } = await ok(
    owner,
    `/processes/${id}/document/live/sessions`,
    "POST",
    {},
  );
  await ok(owner, `/processes/${id}/document/transactions`, "POST", {
    sessionId,
    locks: [],
    transaction: createTransaction(document, after, {
      id: randomUUID(),
      baseRevision: before.revision,
    }),
  });
  return after.nodes.at(-1)!.id;
}
/** Submits the draft (with a circuit) or publishes it (without); returns the frozen copy. */
async function freeze(id: string, action: "submit" | "publish") {
  await ok(owner, `/processes/${id}/draft/${action}`, "POST", {
    requestId: randomUUID(),
  });
  const draft = await ok(owner, `/processes/${id}/draft`);
  return (
    action === "submit" ? draft.proposal.id : draft.published.id
  ) as string;
}
async function decide(id: string, action: "approve" | "reject", actor = owner) {
  const draft = await ok(owner, `/processes/${id}/draft`);
  return request(actor, `/processes/${id}/draft/decisions`, "POST", {
    action,
    stateVersion: draft.proposal.stateVersion,
    reason: "",
  });
}
const labels = (snapshot: { document: { nodes: { label: string }[] } }) =>
  snapshot.document.nodes.map((n) => n.label);

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  organization = (
    await ok(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Published reading",
    })
  ).id;
  catalog = (await ok(owner, "/catalogs", "POST", { name: "Processus" })).id;
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  const viewer = roles.find((r) => r.systemKey === "viewer")!.id;
  for (const user of [reader, validator]) {
    await ok(owner, "/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId: viewer,
    });
    await ok(owner, `/catalogs/${catalog}/permissions`, "POST", {
      userId: user.user.id,
      roleId: null,
      permission: "view",
    });
  }
});
afterAll(async () => {
  await app.close();
  await database.close();
  const tables = (
    await admin.query(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='org_id'",
    )
  ).rows.map((r: { table_name: string }) => r.table_name);
  for (let pass = 0; pass < 6; pass++)
    for (const table of tables)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
        .catch(() => undefined);
  await admin.query("DELETE FROM organizations WHERE id=$1", [organization]);
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("without a circuit: Brouillon hidden, one shared document; under a circuit the published version, frozen", async () => {
  const id = await entry("Expédier");
  await draw(id, "Préparer");
  // Brouillon: hidden from the reader, in the list and on the diagram.
  expect((await request(reader, `/processes/${id}/context`)).statusCode).toBe(
    403,
  );
  const hidden = await ok(reader, `/catalogs/${catalog}`);
  expect(hidden.processes.map((p: { id: string }) => p.id)).not.toContain(id);
  // Actif without a published version: the work in progress.
  const record = (await ok(owner, `/processes/${id}/context`)).process;
  await ok(owner, `/catalogs/${catalog}/processes/${id}`, "PUT", {
    name: record.name,
    description: record.description,
    categoryId: record.categoryId,
    status: "active",
    version: record.version,
  });
  expect(await ok(reader, `/processes/${id}/context`)).toMatchObject({
    reading: "current",
    published: null,
  });
  expect(labels(await ok(reader, `/processes/${id}/document`))).toEqual([
    "Préparer",
  ]);
  // Published, then changed: the reader keeps the published version.
  const version = await freeze(id, "publish");
  const added = await draw(id, "Brouillon de travail");
  const renamed = (await ok(owner, `/processes/${id}/context`)).process;
  await ok(owner, `/catalogs/${catalog}/processes/${id}`, "PUT", {
    name: "Expédier (en cours)",
    description: renamed.description,
    categoryId: renamed.categoryId,
    status: "active",
    version: renamed.version,
  });
  // Without a workflow, reading and writing share one document (owner review 2026-12-11).
  const shared = await ok(reader, `/processes/${id}/context`);
  expect(shared).toMatchObject({ reading: "current" });
  expect(shared.process.name).toBe("Expédier (en cours)");
  // Under a workflow, the reader keeps the published version.
  const circuit = await ok(owner, `/catalogs/${catalog}/validation`);
  await ok(
    owner,
    `/catalogs/${catalog}/validation`,
    "PUT",
    circuitBody({
      revision: circuit.revision,
      steps: [
        {
          name: "Qualité",
          validators: [{ subjectType: "user", subjectId: validator.user.id }],
        },
      ],
      authorCanValidate: true,
    }),
  );
  const read = await ok(reader, `/processes/${id}/context`);
  expect(read).toMatchObject({
    reading: "published",
    published: { id: version, number: 1, status: "published" },
    changed: false,
  });
  expect(read.process.name).toBe("Expédier");
  const frozen = await ok(reader, `/processes/${id}/document`);
  expect(frozen.editable).toBe(false);
  expect(labels(frozen)).toEqual(["Préparer"]);
  // The routes of the work in progress refuse a reader of the published version.
  for (const path of [
    `/processes/${id}/document/elements?limit=50`,
    `/processes/${id}/document/elements/${added}/neighborhood`,
  ]) {
    const refused = await request(reader, path);
    expect(refused.statusCode, path).toBe(403);
    expect(refused.json().error).toBe("PUBLISHED_VERSION_ONLY");
  }
  // RACI and decorations follow the copy; an element of the work is unknown there.
  const matrix = await ok(reader, `/processes/${id}/responsibility-matrix`);
  expect(matrix.documentRevision).toBe(frozen.revision);
  expect(
    (
      await request(
        reader,
        `/processes/${id}/document/elements/${added}/responsibilities`,
      )
    ).statusCode,
  ).toBe(404);
  const projection = await ok(reader, `/processes/${id}/canvas-projection`);
  expect(projection.documentRevision).toBe(frozen.revision);
  // Presence: the reader follows nobody's work in progress.
  const owners = await ok(
    owner,
    `/processes/${id}/document/live/sessions`,
    "POST",
    {},
  );
  const session = (
    await ok(reader, `/processes/${id}/document/live/sessions`, "POST", {})
  ).sessionId;
  const state = await ok(
    reader,
    `/processes/${id}/document/live/${session}`,
    "POST",
    {
      sequence: 1,
      presence: {
        selectedElementIds: [frozen.document.nodes[0].id],
        cursor: { x: 1, y: 1 },
      },
    },
  );
  expect(
    state.participants.map((p: { sessionId: string }) => p.sessionId),
  ).toEqual([session]);
  expect(owners.sessionId).not.toBe(session);
  // The writer reads the work in progress and learns that it changed.
  const writer = await ok(owner, `/processes/${id}/context`);
  expect(writer).toMatchObject({
    reading: "current",
    published: { id: version, number: 1 },
    changed: true,
  });
  expect(labels(await ok(owner, `/processes/${id}/document`))).toEqual([
    "Préparer",
    "Brouillon de travail",
  ]);
});

it("with a circuit: never published is hidden, the validator reads the version to decide", async () => {
  const circuit = await ok(owner, `/catalogs/${catalog}/validation`);
  await ok(
    owner,
    `/catalogs/${catalog}/validation`,
    "PUT",
    circuitBody({
      revision: circuit.revision,
      enabled: true,
      steps: [
        {
          name: "Qualité",
          validators: [{ subjectType: "user", subjectId: validator.user.id }],
        },
      ],
      authorCanValidate: true,
      multiStepValidator: false,
      categories: [],
    }),
  );
  const id = await entry("Contrôler");
  await draw(id, "Mesurer");
  for (const user of [reader, validator])
    expect((await request(user, `/processes/${id}/context`)).statusCode).toBe(
      403,
    );
  const submitted = await freeze(id, "submit");
  // A change of meaning during approval moves the proposal to the new copy (ADR 0043).
  await draw(id, "Après soumission");
  const version = (await ok(owner, `/processes/${id}/draft`)).proposal.id;
  expect(version).not.toBe(submitted);
  // The reader still sees nothing; the validator reads the proposal.
  expect((await request(reader, `/processes/${id}/context`)).statusCode).toBe(
    403,
  );
  expect(await ok(validator, `/processes/${id}/context`)).toMatchObject({
    reading: "published",
    published: { id: version, status: "review" },
  });
  expect(labels(await ok(validator, `/processes/${id}/document`))).toEqual([
    "Mesurer",
    "Après soumission",
  ]);
  // The last approval publishes: the reader now reads that version.
  expect((await decide(id, "approve", validator)).statusCode).toBe(200);
  expect(await ok(reader, `/processes/${id}/context`)).toMatchObject({
    reading: "published",
    published: { id: version, status: "published" },
  });
  expect(labels(await ok(reader, `/processes/${id}/document`))).toEqual([
    "Mesurer",
    "Après soumission",
  ]);
});

it("the hierarchy numbers do not depend on who looks", async () => {
  await entry("Archiver les preuves");
  const detail = await ok(owner, `/catalogs/${catalog}`);
  const seen = await ok(reader, `/catalogs/${catalog}`);
  expect(Object.keys(seen.numbers).length).toBeGreaterThan(0);
  expect(Object.keys(seen.numbers).length).toBeLessThan(
    Object.keys(detail.numbers).length,
  );
  for (const [id, number] of Object.entries(seen.numbers))
    expect(detail.numbers[id], id).toBe(number);
});

it("the feed carries the publication, without the entries a reader cannot see", async () => {
  const { token } = await ok(reader, "/odata/tokens", "POST", {
    name: "Power BI",
    expiresInDays: 30,
  });
  const response = await fetch(`${app.base}/odata/v1/Diagrams`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  const rows = (
    (await response.json()) as {
      value: {
        name: string;
        publicationStatus: string;
        publishedVersion: number | null;
        publishedAt: string | null;
      }[];
    }
  ).value;
  expect(rows.map((r) => r.name).sort()).toEqual(["Contrôler", "Expédier"]);
  for (const row of rows) {
    // Contrôler was published from its second copy: the proposal moved during approval.
    expect(row).toMatchObject({
      publicationStatus: "published",
      publishedVersion: row.name === "Contrôler" ? 2 : 1,
    });
    expect(Number.isNaN(Date.parse(row.publishedAt!))).toBe(false);
  }
});

it("with a circuit: a grouping level stays readable, a review in progress stays Actif for readers", async () => {
  type Row = { id: string; status: string };
  const seen = async (user: IdentitySession, query = "") =>
    (
      (await ok(user, `/processes?catalogId=${catalog}${query}`))
        .processes as Row[]
    ).map((row) => [row.id, row.status]);
  // A level without a diagram has no version to publish: its manager keeps it Actif.
  const group = await entry("Regrouper", { diagram: false });
  const record = (await ok(owner, `/processes/${group}/context`)).process as {
    version: number;
  };
  await ok(owner, `/catalogs/${catalog}/processes/${group}`, "PUT", {
    name: "Regrouper",
    description: "",
    categoryId: null,
    status: "active",
    version: record.version,
  });
  expect(await seen(reader)).toContainEqual([group, "active"]);
  // Saving the circuit again keeps it so.
  const circuit = await ok(owner, `/catalogs/${catalog}/validation`);
  await ok(
    owner,
    `/catalogs/${catalog}/validation`,
    "PUT",
    circuitBody({
      revision: circuit.revision,
      enabled: true,
      steps: [
        {
          name: "Qualité",
          validators: [{ subjectType: "user", subjectId: validator.user.id }],
        },
      ],
      authorCanValidate: true,
      multiStepValidator: false,
      categories: [],
    }),
  );
  expect(await seen(reader)).toContainEqual([group, "active"]);
  // Its children are under it; a child's category follows the parent, and says so.
  const child = await entry("Classer", { parentId: group });
  const category = (
    await ok(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Ailleurs",
    })
  ).id as string;
  const childRecord = (await ok(owner, `/processes/${child}/context`))
    .process as { version: number; status: string };
  const moved = await request(
    owner,
    `/catalogs/${catalog}/processes/${child}`,
    "PUT",
    {
      name: "Classer",
      description: "",
      categoryId: category,
      status: childRecord.status,
      version: childRecord.version,
    },
  );
  expect(moved.statusCode).toBe(409);
  expect(moved.json().error).toBe("PROCESS_CATEGORY_FOLLOWS_PARENT");
  // A published diagram with a new version in review: writers and the validator see
  // the review, a reader sees the published entry.
  const id = await entry("Vérifier");
  await draw(id, "Premier");
  await freeze(id, "submit");
  expect((await decide(id, "approve", validator)).statusCode).toBe(200);
  await draw(id, "Second");
  await freeze(id, "submit");
  expect(await seen(owner)).toContainEqual([id, "review"]);
  expect(await seen(validator)).toContainEqual([id, "review"]);
  expect(await seen(reader)).toContainEqual([id, "active"]);
  expect(await seen(reader, "&status=review")).not.toContainEqual([
    id,
    "active",
  ]);
  expect(
    (await seen(reader, "&status=review")).map(([row]) => row),
  ).not.toContain(id);
  expect((await ok(reader, "/overview")).reviewCount).toBe(0);
});
