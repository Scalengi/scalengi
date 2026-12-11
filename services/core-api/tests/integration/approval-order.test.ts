// Who decides which step: an administrator may decide any step in place of its
// validators (without the proposal waiting for them), a validator sees why they may not
// decide, and a workflow may open all its steps at once (ADR 0044).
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
const users = ["owner", "first", "second", "third"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `order-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `Ord ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, first, second, third] = users as [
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
let parallelCatalog = "";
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
async function entry(
  name: string,
  extra: Record<string, unknown> = {},
  into = catalog,
) {
  return (
    await ok(owner, `/catalogs/${into}/processes`, "POST", {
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
/** Submits the draft to the circuit and returns the proposal. */
async function submit(id: string) {
  const response = await request(
    owner,
    `/processes/${id}/draft/submit`,
    "POST",
    {
      requestId: randomUUID(),
    },
  );
  expect(response.statusCode, response.body).toBe(200);
  return (await ok(owner, `/processes/${id}/draft`)).proposal.id as string;
}
async function decide(
  id: string,
  action: "approve" | "reject",
  actor = owner,
  reason = "",
) {
  const draft = await ok(owner, `/processes/${id}/draft`);
  return request(actor, `/processes/${id}/draft/decisions`, "POST", {
    action,
    stateVersion: draft.proposal?.stateVersion ?? 1,
    reason,
  });
}
const step = (name: string, user: IdentitySession) => ({
  name,
  validators: [{ subjectType: "user", subjectId: user.user.id }],
});
async function circuit(into: string, steps: unknown[], parallel = false) {
  const current = await ok(owner, `/catalogs/${into}/validation`);
  await ok(
    owner,
    `/catalogs/${into}/validation`,
    "PUT",
    circuitBody({
      revision: current.revision,
      enabled: true,
      steps,
      parallel,
      categories: [],
    }),
  );
}
const progress = async (id: string, user: IdentitySession) =>
  (await ok(user, `/processes/${id}/draft`)).progress;
const status = async (id: string) =>
  (await ok(owner, `/processes/${id}/history`)).versions.map(
    (v: { status: string }) => v.status,
  );

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  organization = (
    await ok(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Approval order",
    })
  ).id;
  catalog = (await ok(owner, "/catalogs", "POST", { name: "En série" })).id;
  parallelCatalog = (
    await ok(owner, "/catalogs", "POST", { name: "En parallèle" })
  ).id;
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  const viewer = roles.find((r) => r.systemKey === "viewer")!.id;
  const member = roles.find((r) => r.systemKey === "member")!.id;
  // The first validator also writes in the catalogue: they keep reading the draft
  // once their step is decided, and see why they may not decide the next one.
  for (const user of [first, second, third]) {
    await ok(owner, "/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId: user === first ? member : viewer,
    });
    for (const into of [catalog, parallelCatalog])
      await ok(owner, `/catalogs/${into}/permissions`, "POST", {
        userId: user.user.id,
        roleId: null,
        permission: user === first && into === catalog ? "manage" : "view",
      });
  }
  await circuit(catalog, [step("Qualité", first), step("Direction", first)]);
  await circuit(
    parallelCatalog,
    [
      step("Qualité", first),
      step("Maintenance", second),
      step("Direction", third),
    ],
    true,
  );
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

it("a validator sees why they may not decide a second step", async () => {
  const id = await entry("Expédier");
  await draw(id, "Préparer");
  await submit(id);
  expect(await progress(id, first)).toMatchObject({
    canDecide: true,
    asAdministrator: false,
    refusal: null,
    parallel: false,
  });
  expect((await decide(id, "approve", first)).statusCode).toBe(200);
  // Named on both steps, without the multi-step option: refused, and told why.
  expect(await progress(id, first)).toMatchObject({
    stage: 1,
    canDecide: false,
    refusal: "REVIEW_STAGE_ALREADY_DECIDED",
  });
  const refused = await decide(id, "approve", first);
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("REVIEW_STAGE_ALREADY_DECIDED");
  // The administrator decides the step in place of its validator.
  expect(await progress(id, owner)).toMatchObject({
    canDecide: true,
    asAdministrator: true,
  });
  const decided = (await progress(id, owner)).decisions;
  expect((await decide(id, "approve", owner)).statusCode).toBe(200);
  expect(await status(id)).toContain("published");
  // The validator's agreement and the administrator's decision stay apart.
  expect(decided).toMatchObject([
    { stage: 0, actorId: first.user.id, asAdministrator: false },
  ]);
  const audited = (
    await admin.query(
      "SELECT details FROM audit_events WHERE org_id=$1 AND resource_id=$2 \
       AND action IN ('process.version.stage_approved','process.version.approve') \
       ORDER BY id",
      [organization, id],
    )
  ).rows.map((r: { details: Record<string, unknown> }) => r.details);
  expect(audited).toHaveLength(2);
  expect(audited[0]!["asAdministrator"]).toBeUndefined();
  expect(audited[1]).toMatchObject({ stage: 2, asAdministrator: true });
});

it("an administrator decides any step, without the proposal waiting for them", async () => {
  const id = await entry("Recevoir");
  await draw(id, "Contrôler");
  await submit(id);
  // The administrator wrote the proposal and is named nowhere: they still decide.
  expect(await progress(id, owner)).toMatchObject({
    canDecide: true,
    asAdministrator: true,
    refusal: null,
  });
  expect((await ok(owner, "/overview")).pendingCount).toBe(0);
  expect((await ok(first, "/overview")).pendingCount).toBe(1);
  expect((await decide(id, "approve", owner)).statusCode).toBe(200);
  const detail = (await ok(owner, `/processes/${id}/draft`)).progress;
  expect(detail.decisions).toMatchObject([
    {
      stage: 0,
      actorId: owner.user.id,
      action: "approve",
      asAdministrator: true,
    },
  ]);
  expect((await decide(id, "approve", owner)).statusCode).toBe(200);
  expect(await status(id)).toContain("published");
});

it("a parallel workflow opens every step at once", async () => {
  const id = await entry("Réparer", {}, parallelCatalog);
  await draw(id, "Diagnostiquer");
  const version = await submit(id);
  // Every validator is told and sees the proposal waiting for them.
  for (const [user, name] of [
    [first, "Qualité"],
    [second, "Maintenance"],
    [third, "Direction"],
  ] as const) {
    expect((await ok(user, "/overview")).pendingCount).toBe(1);
    const told = (await ok(user, "/notifications")).notifications.filter(
      (n: { kind: string; data: { versionId?: string } }) =>
        n.kind === "review.requested" && n.data.versionId === version,
    );
    expect(told).toMatchObject([{ data: { versionId: version, step: name } }]);
    expect(await progress(id, user)).toMatchObject({
      canDecide: true,
      parallel: true,
      // Each validator decides their own step, not the first one still open.
      decidingStage: [first, second, third].indexOf(user),
    });
  }
  // Any order: the second step first, then the first; each decides their own step.
  expect((await decide(id, "approve", second)).statusCode).toBe(200);
  expect((await decide(id, "approve", first)).statusCode).toBe(200);
  expect((await ok(second, "/overview")).pendingCount).toBe(0);
  expect((await ok(third, "/overview")).pendingCount).toBe(1);
  expect(await status(id)).not.toContain("published");
  const midway = await progress(id, third);
  expect(midway.stage).toBe(2);
  expect(midway.decidingStage).toBe(2);
  expect(
    midway.decisions.map((d: { stage: number }) => d.stage).sort(),
  ).toEqual([0, 1]);
  // Nobody is told twice when another step is approved.
  expect(
    (await ok(third, "/notifications")).notifications.filter(
      (n: { kind: string; data: { versionId?: string } }) =>
        n.kind === "review.requested" && n.data.versionId === version,
    ),
  ).toHaveLength(1);
  expect((await decide(id, "approve", third)).statusCode).toBe(200);
  expect(await status(id)).toContain("published");
});

it("a rejection in parallel sends the proposal back", async () => {
  const id = await entry("Nettoyer", {}, parallelCatalog);
  await draw(id, "Dégraisser");
  await submit(id);
  expect((await decide(id, "approve", third)).statusCode).toBe(200);
  expect(
    (await decide(id, "reject", second, "Il manque la consignation"))
      .statusCode,
  ).toBe(200);
  expect((await ok(owner, `/processes/${id}/draft`)).state).toBe("in_progress");
  expect((await ok(first, "/overview")).pendingCount).toBe(0);
});

it("a function's aliases find it, stay unique, and show in the RACI matrix", async () => {
  const dsi = (
    await ok(owner, "/roles", "POST", {
      name: "Direction des systèmes d'information",
      aliases: [" DSI ", "dsi", "Informatique"],
    })
  ).id as string;
  const listed = (await ok(owner, "/roles")).roles.find(
    (r: { id: string }) => r.id === dsi,
  );
  // Trimmed, without repeats.
  expect(listed.aliases).toEqual(["DSI", "Informatique"]);
  const found = await ok(owner, "/roles/search?search=dsi&page=1&limit=20");
  expect(found.roles.map((r: { id: string }) => r.id)).toEqual([dsi]);
  // Another function may not take its name or alias.
  const taken = await request(owner, "/roles", "POST", {
    name: "Systèmes",
    aliases: ["Informatique"],
  });
  expect(taken.statusCode).toBe(409);
  expect(taken.json().error).toBe("ROLE_ALIAS_TAKEN");
  // A save without aliases keeps them; an empty list removes them.
  await ok(owner, `/roles/${dsi}`, "PUT", {
    name: "Direction des systèmes d'information",
  });
  expect(
    (await ok(owner, "/roles")).roles.find((r: { id: string }) => r.id === dsi)
      .aliases,
  ).toEqual(["DSI", "Informatique"]);
  const id = await entry("Équiper");
  const element = await draw(id, "Commander le poste");
  const path = `/processes/${id}/document/elements/${element}/responsibilities`;
  const current = await ok(owner, path);
  await ok(owner, path, "PUT", {
    revision: current.revision,
    assignments: [{ type: "executor", subjectType: "role", subjectId: dsi }],
  });
  const matrix = await ok(owner, `/processes/${id}/responsibility-matrix`);
  expect(matrix.assignments).toMatchObject([
    {
      elementId: element,
      label: "Direction des systèmes d'information",
      alias: "DSI",
    },
  ]);
  await ok(owner, `/roles/${dsi}`, "PUT", {
    name: "Direction des systèmes d'information",
    aliases: [],
  });
  const plain = await ok(owner, `/processes/${id}/responsibility-matrix`);
  expect(plain.assignments[0].alias).toBeUndefined();
});
