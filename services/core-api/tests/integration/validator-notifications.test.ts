// What validators
// and authors are told. Personal notifications at each step, the "awaiting my
// decision" list, named history, entries with versions not deletable,
// withdrawal and republication, step approvals told apart, identical
// captures refused and an exact restore preview.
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
const registry = createRegistryFromLibraries(bundledLibraries);
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "reader", "first", "second"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `validn-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C2c ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, reader, first, second] = users as [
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
async function capture(id: string) {
  const ctx = await ok(owner, `/processes/${id}/context`);
  const snapshot = await ok(owner, `/processes/${id}/document`);
  const heads = await ok(owner, `/processes/${id}/versions`);
  return (
    await ok(owner, `/processes/${id}/versions`, "POST", {
      requestId: randomUUID(),
      responsibilityRevision: heads.responsibilityRevision,
      linkRevision: heads.linkRevision,
      processVersion: ctx.process.version,
      documentRevision: snapshot.revision,
    })
  ).id as string;
}
async function transition(
  id: string,
  version: string,
  action: string,
  actor = owner,
  reason = "",
) {
  const detail = await ok(owner, `/processes/${id}/versions/${version}`);
  return request(
    actor,
    `/processes/${id}/versions/${version}/transitions`,
    "POST",
    { action, stateVersion: detail.version.stateVersion, reason },
  );
}
type Notice = {
  id: string;
  kind: string;
  read: boolean;
  data: Record<string, unknown>;
};
const notices = async (user: IdentitySession) =>
  (await ok(user, "/notifications")).notifications as Notice[];
const reviews = async (user: IdentitySession) =>
  (await notices(user)).filter((n) => n.kind.startsWith("review."));

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  organization = (
    await ok(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Validator notifications",
    })
  ).id;
  catalog = (await ok(owner, "/catalogs", "POST", { name: "Processus" })).id;
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  const viewer = roles.find((r) => r.systemKey === "viewer")!.id;
  for (const user of [reader, first, second]) {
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
  const circuit = await ok(owner, `/catalogs/${catalog}/validation`);
  await ok(owner, `/catalogs/${catalog}/validation`, "PUT", {
    revision: circuit.revision,
    enabled: true,
    steps: [
      {
        name: "Qualité",
        validators: [{ subjectType: "user", subjectId: first.user.id }],
      },
      {
        name: "Direction",
        validators: [{ subjectType: "user", subjectId: second.user.id }],
      },
    ],
    authorCanValidate: false,
    multiStepValidator: false,
    reminderDays: null,
    categories: [],
  });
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

it("each step tells its validators, the author hears the outcome", async () => {
  const id = await entry("Expédier");
  await draw(id, "Préparer");
  const version = await capture(id);
  // The same work again is not a new version.
  const ctx = await ok(owner, `/processes/${id}/context`);
  const snapshot = await ok(owner, `/processes/${id}/document`);
  const heads = await ok(owner, `/processes/${id}/versions`);
  const same = await request(owner, `/processes/${id}/versions`, "POST", {
    requestId: randomUUID(),
    responsibilityRevision: heads.responsibilityRevision,
    linkRevision: heads.linkRevision,
    processVersion: ctx.process.version,
    documentRevision: snapshot.revision,
  });
  expect(same.statusCode).toBe(409);
  expect(same.json().error).toBe("VERSION_UNCHANGED");

  // Submission: the first validator is told, nobody else.
  expect((await transition(id, version, "submit")).statusCode).toBe(200);
  const told = await reviews(first);
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({
    kind: "review.requested",
    read: false,
    data: {
      processId: id,
      versionId: version,
      number: 1,
      name: "Expédier",
      stage: 1,
      step: "Qualité",
      actorName: "C2c owner",
    },
  });
  expect(await reviews(second)).toHaveLength(0);
  expect(await reviews(reader)).toHaveLength(0);
  expect(await reviews(owner)).toHaveLength(0);
  // Only the recipient reads or marks a personal notification.
  expect(
    (await request(reader, `/notifications/${told[0]!.id}/read`, "POST"))
      .statusCode,
  ).toBe(404);
  // "Awaiting my decision": on the home page and as a filter.
  const home = await ok(first, "/overview");
  expect(home.pendingCount).toBe(1);
  expect(home.pending.map((p: { id: string }) => p.id)).toEqual([id]);
  expect((await ok(second, "/overview")).pendingCount).toBe(0);
  expect((await ok(owner, "/overview")).pendingCount).toBe(0);
  const filtered = await ok(first, "/processes?pending=true");
  expect(filtered.processes.map((p: { id: string }) => p.id)).toEqual([id]);
  expect((await ok(second, "/processes?pending=true")).total).toBe(0);

  // First step agreed: the second validator is told; the step is recorded.
  expect((await transition(id, version, "approve", first)).statusCode).toBe(
    200,
  );
  expect((await ok(first, "/overview")).pendingCount).toBe(0);
  expect((await ok(second, "/overview")).pendingCount).toBe(1);
  expect(await reviews(second)).toMatchObject([
    { kind: "review.requested", data: { stage: 2, step: "Direction" } },
  ]);
  const detail = await ok(owner, `/processes/${id}/versions/${version}`);
  const approval = detail.events.find(
    (e: { action: string }) => e.action === "approve",
  );
  expect(approval).toMatchObject({
    toStatus: "review",
    stage: 0,
    actorName: "C2c first",
  });
  const progress = await ok(
    owner,
    `/processes/${id}/versions/${version}/review`,
  );
  expect(progress.names[second.user.id]).toBe("C2c second");
  expect(progress.names[first.user.id]).toBe("C2c first");
  const audit = await admin.query(
    "SELECT action FROM audit_events WHERE org_id=$1 AND resource_id=$2 ORDER BY id",
    [organization, id],
  );
  expect(audit.rows.map((r: { action: string }) => r.action)).toContain(
    "process.version.stage_approved",
  );

  // Rejection: the author is told why.
  expect(
    (await transition(id, version, "reject", second, "Manque une étape"))
      .statusCode,
  ).toBe(200);
  expect(await reviews(owner)).toMatchObject([
    {
      kind: "review.rejected",
      data: { reason: "Manque une étape", actorName: "C2c second" },
    },
  ]);

  // Submitted again (a new round), the first validator is told again.
  expect((await transition(id, version, "submit")).statusCode).toBe(200);
  expect(
    (await reviews(first)).filter((n) => n.kind === "review.requested"),
  ).toHaveLength(2);
  expect((await transition(id, version, "approve", first)).statusCode).toBe(
    200,
  );
  expect((await transition(id, version, "approve", second)).statusCode).toBe(
    200,
  );
  // The last approval publishes, and the author hears it.
  const published = await ok(owner, `/processes/${id}/versions/${version}`);
  expect(published.version.status).toBe("published");
  expect((await reviews(owner)).map((n) => n.kind)).toEqual([
    "review.published",
    "review.rejected",
  ]);
  const last = published.events.filter(
    (e: { action: string }) => e.action === "approve",
  );
  expect(last.at(-1)).toMatchObject({ toStatus: "approved", stage: 1 });
});

it("Gérer withdraws a version from review and republishes an archived one", async () => {
  const id = await entry("Facturer");
  await draw(id, "Émettre");
  const version = await capture(id);
  expect((await transition(id, version, "submit")).statusCode).toBe(200);
  expect((await transition(id, version, "withdraw")).statusCode).toBe(200);
  const detail = await ok(owner, `/processes/${id}/versions/${version}`);
  expect(detail.version.status).toBe("draft");
  expect(detail.events.at(-1)).toMatchObject({
    action: "withdraw",
    fromStatus: "review",
    toStatus: "draft",
  });
  // A validator cannot withdraw.
  expect((await transition(id, version, "submit")).statusCode).toBe(200);
  expect((await transition(id, version, "withdraw", first)).statusCode).toBe(
    403,
  );
  expect((await transition(id, version, "approve", first)).statusCode).toBe(
    200,
  );
  expect((await transition(id, version, "approve", second)).statusCode).toBe(
    200,
  );
  // Archived, the entry has no published version; republishing brings it back.
  expect(
    (await transition(id, version, "archive", owner, "Revue annuelle"))
      .statusCode,
  ).toBe(200);
  expect(
    (await ok(owner, `/processes/${id}/versions`)).publishedVersionId,
  ).toBeNull();
  expect((await transition(id, version, "publish")).statusCode).toBe(200);
  expect(
    (await ok(owner, `/processes/${id}/versions`)).publishedVersionId,
  ).toBe(version);
});

it("saved versions keep the entry; restoring an identical copy changes nothing", async () => {
  const id = await entry("Livrer");
  await draw(id, "Charger");
  const version = await capture(id);
  const context = await ok(owner, `/processes/${id}/context`);
  expect(context).toMatchObject({
    deletable: false,
    deleteBlocked: "versions",
    versionCount: 1,
  });
  const refused = await request(
    owner,
    `/catalogs/${catalog}/processes/${id}`,
    "DELETE",
  );
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error).toBe("PROCESS_HAS_VERSIONS");
  // An entry without versions keeps the usual rule.
  const empty = await entry("Sans version");
  expect(await ok(owner, `/processes/${empty}/context`)).toMatchObject({
    deletable: true,
    deleteBlocked: null,
    versionCount: 0,
  });
  const preview = await ok(
    owner,
    `/processes/${id}/versions/${version}/restore-preview`,
  );
  expect(preview.changes).toEqual({
    added: 0,
    removed: 0,
    changed: 0,
    responsibilities: 0,
    links: 0,
    metadata: [],
  });
  expect(preview.issues).toEqual([]);
});
