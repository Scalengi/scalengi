import { beforeAll, beforeEach, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  addNode,
  connectNodes,
  moveNode,
  moveNodeLabel,
  placeLinkLabel,
  removeNode,
  renameNode,
  applyTransaction,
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
  processChangesSchema,
  processDraftSchema,
  processHistorySchema,
  processVersionSchema,
} from "@scalengi/contracts";
import type { IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
import { circuitBody } from "../support/validation.js";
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
async function createFixtureApp() {
  return createApp(
    // Restarted before each test: rate limit counters must not carry over.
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
}
let app = await createFixtureApp();
beforeEach(async () => {
  await app.close();
  app = await createFixtureApp();
});
let organization: string, foreign: string, catalog: string;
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
      name: "Versions recette",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Modeling étranger",
    })
  ).json().id;
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Modeling" })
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
    "process_public_shares",
    "process_review_decisions",
    "process_reviews",
    "category_validation",
    "catalog_validation",
    "validation_workflows",
    "process_version_restores",
    "modeling_process_links",
    "inventory_relations",
    "inventory_objects",
    "inventory_definitions",
    "process_version_events",
    "process_versions",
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

/**
 * Submitting or publishing a draft identical to the version in force is refused. A test
 * that publishes again first changes the record, as a person would change the diagram.
 */
async function changeIfCaptured(id: string) {
  if ((await readDraft(id)).changed) return;
  const record = (await request(owner, `/processes/${id}/context`)).json()
    .process;
  const response = await request(
    owner,
    `/catalogs/${record.catalogId}/processes/${id}`,
    "PUT",
    {
      name: record.name,
      // A real change of the record: the draft differs from the version in force.
      description: record.description.endsWith(".")
        ? record.description.slice(0, -1)
        : `${record.description}.`.slice(0, 2000),
      categoryId: record.categoryId,
      status: record.status,
      version: record.version,
    },
  );
  expect(response.statusCode, response.body).toBe(200);
}
async function readDraft(id: string, actor = owner) {
  const response = await request(actor, `/processes/${id}/draft`);
  expect(response.statusCode, response.body).toBe(200);
  return processDraftSchema.parse(response.json());
}
async function readHistory(id: string, actor = owner, query = "") {
  const response = await request(actor, `/processes/${id}/history${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return processHistorySchema.parse(response.json());
}
function draftAction(
  id: string,
  action: "submit" | "publish" | "withdraw",
  actor = owner,
  body: Record<string, unknown> = {},
) {
  return request(actor, `/processes/${id}/draft/${action}`, "POST", body);
}
/** Approve or refuse the proposal at its current state, unless one is given. */
async function decide(
  id: string,
  action: "approve" | "reject",
  actor = owner,
  reason = "",
  stateVersion?: number,
) {
  const state =
    stateVersion ?? (await readDraft(id)).proposal?.stateVersion ?? 1;
  return request(actor, `/processes/${id}/draft/decisions`, "POST", {
    action,
    stateVersion: state,
    reason,
  });
}
/**
 * Freezes the draft as a copy: published without a circuit, submitted with one. Returns
 * the copy, which is the version in force or the proposal in approval.
 */
async function captureVersion(id: string, actor = owner) {
  await changeIfCaptured(id);
  const draft = await readDraft(id, actor);
  const response = await draftAction(
    id,
    draft.circuit ? "submit" : "publish",
    actor,
    { requestId: randomUUID() },
  );
  expect(response.statusCode, response.body).toBe(200);
  const after = await readDraft(id, actor);
  const copy = draft.circuit ? after.proposal : after.published;
  expect(copy).not.toBeNull();
  return { id: copy!.id };
}
async function readVersion(id: string, versionId: string, actor = owner) {
  const response = await request(
    actor,
    `/processes/${id}/history/${versionId}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  const version = processVersionSchema.parse(response.json());
  // The contract leaves the snapshot open; these tests read its document.
  return version as typeof version & {
    snapshot: { document: DiagramDocument };
  };
}
/** A catalogue with its validation circuit on. */
async function circuitCatalog(
  steps: unknown[] = [
    {
      name: "Validation",
      validators: [{ subjectType: "user", subjectId: owner.user.id }],
      backups: [],
    },
  ],
  options: { authorCanValidate?: boolean; multiStepValidator?: boolean } = {},
) {
  const c = (
    await request(owner, "/catalogs", "POST", {
      name: `Circuit ${randomUUID().slice(0, 8)}`,
    })
  ).json().id as string;
  expect(
    (
      await request(owner, `/catalogs/${c}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
  const saved = await request(
    owner,
    `/catalogs/${c}/validation`,
    "PUT",
    circuitBody({
      ...circuitInput(steps, options),
      revision: 0,
    }),
  );
  expect(saved.statusCode, saved.body).toBe(200);
  return c;
}
function circuitInput(
  steps: unknown[],
  options: { authorCanValidate?: boolean; multiStepValidator?: boolean } = {},
) {
  return {
    enabled: true,
    steps,
    authorCanValidate: options.authorCanValidate ?? true,
    multiStepValidator: options.multiStepValidator ?? true,
    categories: [],
  };
}
const user = (who: IdentitySession) => ({
  subjectType: "user",
  subjectId: who.user.id,
});
it("submits the draft, refuses with a reason, publishes on the last approval and keeps the versions that were in force", async () => {
  const c = await circuitCatalog();
  const id = await createProcessFixture(owner, c);
  const initial = await snapshot(id);
  const document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Versionnée",
  );
  expect((await post(id, tx(initial.document, document, 0))).statusCode).toBe(
    200,
  );
  const before = await readDraft(id);
  expect(before).toMatchObject({
    state: "in_progress",
    circuit: true,
    changed: true,
    proposal: null,
    published: null,
    canSubmit: true,
    canPublish: false,
  });
  // With a circuit nobody publishes directly.
  expect(
    (
      await draftAction(id, "publish", owner, { requestId: randomUUID() })
    ).json().error,
  ).toBe("VALIDATION_REQUIRED");
  const requestId = randomUUID();
  expect(
    (await draftAction(id, "submit", owner, { requestId })).statusCode,
  ).toBe(200);
  // A retried submission answers like the first one.
  expect(
    (await draftAction(id, "submit", owner, { requestId })).statusCode,
  ).toBe(200);
  const proposed = await readDraft(id);
  expect(proposed.state).toBe("in_approval");
  expect(proposed.canSubmit).toBe(false);
  expect(proposed.progress?.canDecide).toBe(true);
  const first = proposed.proposal!.id;
  expect(
    (await draftAction(id, "submit", owner, { requestId: randomUUID() })).json()
      .error,
  ).toBe("DRAFT_IN_APPROVAL");
  // A refusal needs a reason.
  expect((await decide(id, "reject")).statusCode).toBe(400);
  expect(
    (await decide(id, "reject", owner, "Préciser la responsabilité"))
      .statusCode,
  ).toBe(200);
  const refused = await readDraft(id);
  expect(refused.state).toBe("in_progress");
  expect(refused.refusal?.reason).toBe("Préciser la responsabilité");
  expect(refused.refusal?.actorId).toBe(owner.user.id);
  // A refused proposal was never in force: it is not in the history.
  expect(
    (await request(owner, `/processes/${id}/history/${first}`)).statusCode,
  ).toBe(404);
  expect((await readHistory(id)).total).toBe(0);
  expect(
    (await draftAction(id, "submit", owner, { requestId: randomUUID() }))
      .statusCode,
  ).toBe(200);
  expect((await readDraft(id)).refusal).toBeNull();
  expect((await decide(id, "approve")).statusCode).toBe(200);
  const published = await readDraft(id);
  expect(published.state).toBe("in_progress");
  expect(published.changed).toBe(false);
  expect(published.canSubmit).toBe(false);
  const v1 = published.published!.id;
  const inForce = await readVersion(id, v1);
  expect(inForce.version.status).toBe("published");
  expect(inForce.version.publishedAt).not.toBeNull();
  expect(inForce.version.supersededAt).toBeNull();
  expect(inForce.snapshot.document).toEqual(document);
  expect(inForce.snapshot.editable).toBe(false);
  expect(inForce.events.map((e) => e.action)).toEqual([
    "capture",
    "submit",
    "approve",
    "publish",
  ]);
  expect(inForce.events[3]!.reason).toBe(
    "Published automatically after the last approval",
  );
  expect(inForce.metadata).not.toHaveProperty("favorite");
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.status,
  ).toBe("active");
  // An identical draft is not submitted again.
  expect(
    (await draftAction(id, "submit", owner, { requestId: randomUUID() })).json()
      .error,
  ).toBe("DRAFT_UNCHANGED");
  const second = await captureVersion(id);
  expect((await decide(id, "approve")).statusCode).toBe(200);
  const superseded = await readVersion(id, v1);
  expect(superseded.version.status).toBe("archived");
  expect(superseded.version.supersededAt).not.toBeNull();
  expect(superseded.events.map((e) => e.action).at(-1)).toBe("supersede");
  const history = await readHistory(id);
  expect(
    history.versions.map((v) => [v.number, v.supersededAt === null]),
  ).toEqual([
    [3, true],
    [2, false],
  ]);
  expect(history.versions[0]!.id).toBe(second.id);
  expect(history.versions[0]!.publishedBy).toBe(owner.user.id);
  expect(
    (await request(owner, `/catalogs/${c}/processes/${id}`, "DELETE"))
      .statusCode,
  ).toBe(409);
  expect((await snapshot(id)).document).toEqual(document);
});
it("publishes directly without a circuit, for managers only", async () => {
  const id = await createProcessFixture();
  const draft = await readDraft(id);
  expect(draft).toMatchObject({
    circuit: false,
    canPublish: true,
    canSubmit: false,
  });
  expect(
    (await draftAction(id, "submit", owner, { requestId: randomUUID() })).json()
      .error,
  ).toBe("VALIDATION_DISABLED");
  expect(
    (
      await request(owner, `/processes/${id}/permissions`, "POST", {
        userId: reader.user.id,
        roleId: null,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  expect((await readDraft(id, reader)).canPublish).toBe(false);
  expect(
    (await draftAction(id, "publish", reader, { requestId: randomUUID() }))
      .statusCode,
  ).toBe(403);
  const published = await captureVersion(id);
  expect((await readDraft(id)).published?.id).toBe(published.id);
  expect(
    (
      await draftAction(id, "publish", owner, { requestId: randomUUID() })
    ).json().error,
  ).toBe("DRAFT_UNCHANGED");
  expect(
    (await readVersion(id, published.id)).events.map((e) => e.action),
  ).toEqual(["capture", "publish"]);
});
it("lets delegated editors submit but reserves decisions to validators, and revokes historical reads", async () => {
  const c = await circuitCatalog();
  const id = await createProcessFixture(owner, c);
  for (const path of ["draft", "history"])
    expect((await request(reader, `/processes/${id}/${path}`)).statusCode).toBe(
      403,
    );
  expect(
    (
      await request(owner, `/processes/${id}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  const proposal = await captureVersion(id, reader);
  for (const action of ["approve", "reject"] as const)
    expect((await decide(id, action, reader, "Motif")).statusCode).toBe(403);
  // An author may take their proposal back.
  const state = (await readDraft(id)).proposal!.stateVersion;
  expect(
    (await draftAction(id, "withdraw", reader, { stateVersion: state }))
      .statusCode,
  ).toBe(200);
  expect((await readDraft(id)).state).toBe("in_progress");
  await captureVersion(id, reader);
  expect((await decide(id, "approve")).statusCode).toBe(200);
  const inForce = (await readDraft(id)).published!.id;
  expect(inForce).not.toBe(proposal.id);
  expect((await readVersion(id, inForce, reader)).version.createdBy).toBe(
    reader.user.id,
  );
  const grant = (await request(owner, `/processes/${id}/permissions`)).json()
    .permissions[0].id;
  expect(
    (await request(owner, `/processes/${id}/permissions/${grant}`, "DELETE"))
      .statusCode,
  ).toBe(200);
  for (const path of ["draft", "history", `history/${inForce}`]) {
    expect((await request(reader, `/processes/${id}/${path}`)).statusCode).toBe(
      403,
    );
    expect(
      (
        await request(
          outsider,
          `/processes/${id}/${path}`,
          "GET",
          undefined,
          foreign,
        )
      ).statusCode,
    ).toBe(404);
  }
  expect(
    (await draftAction(id, "submit", reader, { requestId: randomUUID() }))
      .statusCode,
  ).toBe(403);
  await database.transaction(owner.user.id, foreign, async (sql) => {
    for (const table of ["process_versions", "process_version_events"])
      expect(
        (await sql.query(`SELECT * FROM ${table} WHERE process_id=$1`, [id]))
          .rowCount,
      ).toBe(0);
  });
});
it("a proposal stays decidable after a layout edit, and the last approval publishes the submitted revision", async () => {
  const c = await circuitCatalog([
    { name: "Métier", validators: [user(owner)], backups: [] },
    { name: "Publication", validators: [user(owner)], backups: [] },
  ]);
  const { id, elementId } = await populated(c);
  const proposal = await captureVersion(id);
  expect((await decide(id, "approve")).statusCode).toBe(200);
  expect((await readDraft(id)).progress?.stage).toBe(1);
  const initial = await snapshot(id);
  // A layout edit: the proposal and its first approval stand (ADR 0043).
  const changed = moveNode(initial.document, elementId, { x: 240, y: 160 });
  expect(
    (await post(id, tx(initial.document, changed, initial.revision)))
      .statusCode,
  ).toBe(200);
  const decided = await decide(id, "approve");
  expect(decided.statusCode, decided.body).toBe(200);
  const history = await readVersion(id, proposal.id);
  expect(history.version).toMatchObject({
    status: "published",
    outdated: true,
  });
  expect(history.snapshot.document).toEqual(initial.document);
  expect(history.events.map((e) => e.action)).toEqual([
    "capture",
    "submit",
    "approve",
    "approve",
    "publish",
  ]);
  // The layout edit made during the approval stays in the draft, ready for the next proposal.
  const after = await readDraft(id);
  expect(after.changed).toBe(true);
  expect(after.canSubmit).toBe(true);
  expect((await snapshot(id)).document).toEqual(changed);
  // With a circuit the status follows the versions: a manual status is ignored.
  const context = (await request(owner, `/processes/${id}/context`)).json();
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/${id}`, "PUT", {
        name: "Nouvelle fiche",
        version: context.process.version,
        status: "draft",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.status,
  ).toBe("active");
  expect((await readVersion(id, proposal.id)).metadata.name).toBe(
    "Schéma de recette",
  );
});
it("serializes competing approvals with one publication", async () => {
  const id = await createProcessFixture(owner, await circuitCatalog());
  await captureVersion(id);
  const state = (await readDraft(id)).proposal!.stateVersion;
  const responses = await Promise.all([
    decide(id, "approve", owner, "", state),
    decide(id, "approve", owner, "", state),
  ]);
  const codes = responses.map((r) => r.statusCode).sort();
  expect(codes[0]).toBe(200);
  expect([403, 409]).toContain(codes[1]);
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM process_versions WHERE org_id=$1 AND process_id=$2 AND status='published'",
        [organization, id],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM process_version_events WHERE org_id=$1 AND process_id=$2 AND action='publish'",
        [organization, id],
      )
    ).rows[0].n,
  ).toBe(1);
});
it("paginates the history without full snapshots, rejects mixed process/version targets and enforces runtime immutability", async () => {
  const id = await createProcessFixture(),
    other = await createProcessFixture();
  const first = await captureVersion(id);
  for (let i = 0; i < 11; i++) await captureVersion(id);
  const page = await readHistory(id, owner, "?page=2&limit=5");
  expect(page.total).toBe(12);
  expect(page.versions.map((v) => v.number)).toEqual([7, 6, 5, 4, 3]);
  expect(page.versions[0]).not.toHaveProperty("snapshot");
  expect(
    (await request(owner, `/processes/${other}/history/${first.id}`))
      .statusCode,
  ).toBe(404);
  expect(
    (await request(owner, `/processes/${id}/history?limit=51`)).statusCode,
  ).toBe(400);
  expect((await readHistory(id, owner, "?search=absent")).total).toBe(0);
  for (const sql of [
    "UPDATE process_versions SET snapshot='{}' WHERE org_id=$1 AND id=$2",
    "DELETE FROM process_versions WHERE org_id=$1 AND id=$2",
    "UPDATE process_version_events SET reason='altérée' WHERE org_id=$1 AND version_id=$2",
    "DELETE FROM process_version_events WHERE org_id=$1 AND version_id=$2",
  ]) {
    await expect(
      database.transaction(owner.user.id, organization, (client) =>
        client.query(sql, [organization, first.id]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  }
  expect((await readVersion(id, first.id)).version.status).toBe("archived");
});
async function readChanges(id: string, actor = owner, query = "") {
  const response = await request(actor, `/processes/${id}/changes${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return processChangesSchema.parse(response.json());
}
it("lists what the draft changes by element, splits meaning from layout and keeps readers out", async () => {
  const id = await createProcessFixture();
  let current = await snapshot(id);
  let document = current.document;
  for (const [x, label] of [
    [0, "Saisir"],
    [200, "Vérifier"],
    [400, "Livrer"],
  ] as const)
    document = addNode(document, registry, "core:activity", { x, y: 0 }, label);
  const [a, b, c] = document.nodes.map((n: { id: string }) => n.id) as [
    string,
    string,
    string,
  ];
  document = connectNodes(document, a, b);
  expect(
    (await post(id, tx(current.document, document, current.revision)))
      .statusCode,
  ).toBe(200);
  // Before a first publication everything is new.
  const first = await readChanges(id);
  expect(first.base).toBeNull();
  expect(first.summary).toEqual({
    added: 4,
    removed: 0,
    changed: 0,
    layout: 0,
  });
  await captureVersion(id);
  expect((await readChanges(id)).total).toBe(0);

  current = await snapshot(id);
  document = moveNode(current.document, a, { x: 30, y: 40 });
  document = renameNode(document, b, "Contrôler");
  document = removeNode(document, c);
  document = addNode(
    document,
    registry,
    "core:activity",
    { x: 600, y: 0 },
    "Facturer",
  );
  expect(
    (await post(id, tx(current.document, document, current.revision)))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/document/elements/${b}/responsibilities`,
        "PUT",
        {
          revision: 0,
          assignments: [
            { type: "executor", subjectType: "user", subjectId: owner.user.id },
          ],
        },
      )
    ).statusCode,
  ).toBe(200);
  const changes = await readChanges(id);
  expect(changes.summary).toEqual({
    added: 1,
    removed: 1,
    changed: 1,
    layout: 1,
  });
  expect(
    changes.changes.map((x) => [x.label, x.change, x.aspects, x.layoutOnly]),
  ).toEqual([
    ["Livrer", "removed", [], false],
    ["Facturer", "added", [], false],
    ["Contrôler", "changed", ["label", "responsibilities"], false],
    ["Saisir", "changed", ["layout"], true],
  ]);
  expect(changes.changes[2]!.labelBefore).toBe("Vérifier");
  const paged = await readChanges(id, owner, "?page=2&limit=3");
  expect(paged.changes.map((x) => x.label)).toEqual(["Saisir"]);
  expect(paged.total).toBe(4);
  expect(
    (await request(owner, `/processes/${id}/changes?limit=500`)).statusCode,
  ).toBe(400);
  // Readers of the catalog only see the version in force; other organizations see nothing.
  const denied = await request(reader, `/processes/${id}/changes`);
  expect(denied.statusCode).toBe(403);
  expect(denied.json().error).toBe("PUBLISHED_VERSION_ONLY");
  expect(
    (
      await request(
        outsider,
        `/processes/${id}/changes`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
});
/** A request from a page that shows the published version (reading mode). */
function readingPublished(user: IdentitySession, path: string) {
  return app.inject({
    url: "/api/v1" + path,
    method: "GET",
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      "x-organization-id": organization,
      "x-scalengi-reading": "published",
    },
  });
}
it("writers land on the published version in reading mode and open the draft to edit", async () => {
  // Published before the workflow is turned on: the published version is read apart
  // only under a workflow (without one, reading and writing share one document).
  const c = (
    await request(owner, "/catalogs", "POST", {
      name: `Lecture ${randomUUID().slice(0, 8)}`,
    })
  ).json().id as string;
  await request(owner, `/catalogs/${c}/permissions`, "POST", {
    userId: reader.user.id,
    permission: "view",
  });
  const { id, elementId } = await populated(c);
  // Without a published version, reading mode shows the draft as before.
  let context = (
    await readingPublished(owner, `/processes/${id}/context`)
  ).json();
  expect(context).toMatchObject({ reading: "current", editable: true });
  await captureVersion(id);
  const saved = await request(
    owner,
    `/catalogs/${c}/validation`,
    "PUT",
    circuitBody({
      ...circuitInput([
        { name: "Validation", validators: [user(owner)], backups: [] },
      ]),
      revision: 0,
    }),
  );
  expect(saved.statusCode, saved.body).toBe(200);
  const current = await snapshot(id);
  const renamed = renameNode(current.document, elementId, "Brouillon renommé");
  expect(
    (await post(id, tx(current.document, renamed, current.revision)))
      .statusCode,
  ).toBe(200);
  context = (await readingPublished(owner, `/processes/${id}/context`)).json();
  expect(context).toMatchObject({
    reading: "published",
    editable: false,
    changed: true,
    level: "manage",
    published: { number: 1 },
  });
  const shown = (
    await readingPublished(owner, `/processes/${id}/document`)
  ).json();
  expect(shown.editable).toBe(false);
  expect(shown.document.nodes[0].label).toBe("Historique");
  // The draft and its changes still answer, and say who changed it last.
  const draft = processDraftSchema.parse(
    (await readingPublished(owner, `/processes/${id}/draft`)).json(),
  );
  expect(draft.changed).toBe(true);
  expect(draft.lastEdit?.actorName).toBe("modeler");
  expect(
    (await readingPublished(owner, `/processes/${id}/changes`)).json().total,
  ).toBe(1);
  // Without the header the same writer edits the draft.
  expect((await snapshot(id)).document.nodes[0].label).toBe(
    "Brouillon renommé",
  );
  expect(
    (await request(owner, `/processes/${id}/context`)).json(),
  ).toMatchObject({
    reading: "current",
    editable: true,
  });
  // A reader gets no banner data: the draft is refused.
  expect(
    (await readingPublished(reader, `/processes/${id}/draft`)).statusCode,
  ).toBe(403);
});
it("archiving drops the draft, leaves the diagram read only and only managers bring it back", async () => {
  const c = await circuitCatalog();
  const { id, elementId } = await populated(c);
  await captureVersion(id);
  expect((await decide(id, "approve")).statusCode).toBe(200);
  const current = await snapshot(id);
  const renamed = renameNode(current.document, elementId, "Brouillon perdu");
  expect(
    (await post(id, tx(current.document, renamed, current.revision)))
      .statusCode,
  ).toBe(200);
  // A delegated editor may edit, not archive someone else's diagram or restore it.
  await request(owner, `/processes/${id}/permissions`, "POST", {
    userId: reader.user.id,
    permission: "edit",
  });
  const record = async () =>
    (await request(owner, `/processes/${id}/context`)).json().process as {
      version: number;
      name: string;
      description: string;
      categoryId: string | null;
      status: string;
    };
  const put = async (who: IdentitySession, status: string) => {
    const r = await record();
    return request(who, `/catalogs/${c}/processes/${id}`, "PUT", {
      version: r.version,
      name: r.name,
      description: r.description,
      status,
      categoryId: r.categoryId,
    });
  };
  expect((await put(reader, "archived")).statusCode).toBe(403);
  expect((await snapshot(id)).document.nodes[0].label).toBe("Brouillon perdu");
  const archived = await put(owner, "archived");
  expect(archived.statusCode, archived.body).toBe(200);
  // The draft is gone: the document is the version in force again.
  expect((await snapshot(id)).document.nodes[0].label).toBe("Historique");
  const context = (await request(owner, `/processes/${id}/context`)).json();
  expect(context).toMatchObject({ editable: false });
  const again = await snapshot(id);
  expect(
    (
      await post(
        id,
        tx(
          again.document,
          renameNode(again.document, elementId, "Non"),
          again.revision,
        ),
      )
    ).statusCode,
  ).toBe(403);
  // Renaming an archived entry is refused; the editor cannot bring it back.
  const r = await record();
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/${id}`, "PUT", {
        version: r.version,
        name: "Renommé",
        description: r.description,
        status: "archived",
        categoryId: r.categoryId,
      })
    ).statusCode,
  ).toBe(403);
  expect((await put(reader, "active")).statusCode).toBe(403);
  const back = await put(owner, "active");
  expect(back.statusCode, back.body).toBe(200);
  expect((await record()).status).toBe("active");
  expect(
    (await request(owner, `/processes/${id}/context`)).json(),
  ).toMatchObject({ editable: true });
  // Back as it was published: the dropped draft leaves no phantom draft behind.
  expect((await readDraft(id)).changed).toBe(false);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().changed,
  ).toBe(false);
});
it("compares an earlier version in force with the published one", async () => {
  const id = await createProcessFixture();
  let current = await snapshot(id);
  const document = addNode(
    current.document,
    registry,
    "core:activity",
    { x: 0, y: 0 },
    "Saisir",
  );
  const node = document.nodes[0]!.id;
  expect(
    (await post(id, tx(current.document, document, current.revision)))
      .statusCode,
  ).toBe(200);
  const first = await captureVersion(id);
  current = await snapshot(id);
  const renamed = renameNode(current.document, node, "Contrôler");
  expect(
    (await post(id, tx(current.document, renamed, current.revision)))
      .statusCode,
  ).toBe(200);
  await captureVersion(id);
  // The right side is version 1, the left side the version 2 in force.
  const older = await readChanges(id, owner, `?version=${first.id}`);
  expect(older.base?.number).toBe(2);
  expect(older.changes.map((c) => [c.label, c.change, c.labelBefore])).toEqual([
    ["Saisir", "changed", "Contrôler"],
  ]);
  expect(
    (await request(owner, `/processes/${id}/changes?version=${randomUUID()}`))
      .statusCode,
  ).toBe(404);
  expect(
    (await request(owner, `/processes/${id}/changes?version=nope`)).statusCode,
  ).toBe(400);
  expect(
    (await request(reader, `/processes/${id}/changes?version=${first.id}`))
      .statusCode,
  ).toBe(403);
});
it("validators compare the proposal, not the draft edited after it", async () => {
  const c = await circuitCatalog([
    { name: "Métier", validators: [user(reader)], backups: [] },
  ]);
  const { id, elementId } = await populated(c);
  const none = await request(owner, `/processes/${id}/changes?proposal=true`);
  expect(none.statusCode).toBe(409);
  expect(none.json().error).toBe("DRAFT_NOT_IN_APPROVAL");
  await captureVersion(id);
  const current = await snapshot(id);
  const later = moveNode(current.document, elementId, { x: 300, y: 0 });
  expect(
    (await post(id, tx(current.document, later, current.revision))).statusCode,
  ).toBe(200);
  // A layout edit does not move the proposal: the validator compares what was submitted.
  const proposal = await readChanges(id, reader, "?proposal=true");
  expect(proposal.base).toBeNull();
  expect(proposal.changes.map((c) => c.label)).toEqual(["Historique"]);
  const copy = (await readDraft(id)).proposal!.id;
  const frozen = await readVersion(id, copy, reader);
  expect(frozen.snapshot.document.nodes[0]!.position).toEqual({ x: 10, y: 20 });
  expect((await snapshot(id)).document.nodes[0]!.position).toEqual({
    x: 300,
    y: 0,
  });
  expect(
    (
      await request(
        outsider,
        `/processes/${id}/changes?proposal=true`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
});
it("a decision names its proposal, a restore during approval moves it, and archiving withdraws it even without a workflow", async () => {
  const c = await circuitCatalog([
    { name: "Métier", validators: [user(reader)], backups: [] },
  ]);
  const { id, elementId } = await populated(c);
  const first = await captureVersion(id);
  // A validator who only reads sees the proposal, never the live draft or the history.
  for (const query of ["", `?version=${first.id}`]) {
    const refused = await request(reader, `/processes/${id}/changes${query}`);
    expect(refused.statusCode, query).toBe(403);
    expect(refused.json().error).toBe("PUBLISHED_VERSION_ONLY");
  }
  await readChanges(id, reader, "?proposal=true");
  // A change of meaning freezes a new proposal with the same state version.
  const reviewed = (await readDraft(id, reader)).proposal!;
  let current = await snapshot(id);
  expect(
    (
      await post(
        id,
        tx(
          current.document,
          renameNode(current.document, elementId, "Revu après"),
          current.revision,
        ),
      )
    ).statusCode,
  ).toBe(200);
  const revised = (await readDraft(id, reader)).proposal!;
  expect(revised.id).not.toBe(reviewed.id);
  expect(revised.stateVersion).toBe(reviewed.stateVersion);
  const stale = await request(
    reader,
    `/processes/${id}/draft/decisions`,
    "POST",
    {
      action: "approve",
      stateVersion: reviewed.stateVersion,
      versionId: reviewed.id,
      reason: "",
    },
  );
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error).toBe("DRAFT_STATE_CONFLICT");
  const approved = await request(
    reader,
    `/processes/${id}/draft/decisions`,
    "POST",
    {
      action: "approve",
      stateVersion: revised.stateVersion,
      versionId: revised.id,
      reason: "",
    },
  );
  expect(approved.statusCode, approved.body).toBe(200);
  const published = (await readDraft(id)).published!;
  // Nothing waits for the validator: the history stays closed to a reader.
  expect(
    (await request(reader, `/processes/${id}/history/${published.id}`))
      .statusCode,
  ).toBe(403);
  // Restoring during approval: the restored content becomes the proposal.
  current = await snapshot(id);
  expect(
    (
      await post(
        id,
        tx(
          current.document,
          renameNode(current.document, elementId, "Proposé ensuite"),
          current.revision,
        ),
      )
    ).statusCode,
  ).toBe(200);
  await captureVersion(id);
  const before = (await readDraft(id)).proposal!.id;
  // A proposal waits: the validator compares it with the version in force.
  expect((await readVersion(id, published.id, reader)).snapshot).toBeTruthy();
  const restored = await request(
    owner,
    `/processes/${id}/history/${published.id}/restore`,
    "POST",
    await restorationInput(
      id,
      published.id,
      editors.get(owner.user.id + organization + `/processes/${id}/document`)!
        .id,
    ),
  );
  expect(restored.statusCode, restored.body).toBe(200);
  const moved = (await readDraft(id)).proposal!;
  expect(moved.id).not.toBe(before);
  expect(
    (await readVersion(id, moved.id)).snapshot.document.nodes[0]!.label,
  ).toBe("Revu après");
  // The workflow removed meanwhile: archiving still withdraws the proposal.
  expect(
    (
      await request(
        owner,
        `/catalogs/${c}/validation`,
        "PUT",
        circuitBody({ ...circuitInput([]), enabled: false, revision: 1 }),
      )
    ).statusCode,
  ).toBe(200);
  expect((await readDraft(id)).proposal?.id).toBe(moved.id);
  const record = (await request(owner, `/processes/${id}/context`)).json()
    .process as {
    version: number;
    name: string;
    description: string;
    categoryId: string | null;
  };
  const archived = await request(
    owner,
    `/catalogs/${c}/processes/${id}`,
    "PUT",
    {
      version: record.version,
      name: record.name,
      description: record.description,
      categoryId: record.categoryId,
      status: "archived",
    },
  );
  expect(archived.statusCode, archived.body).toBe(200);
  expect((await readDraft(id)).proposal).toBeNull();
});
async function notices(user: IdentitySession, kind: string) {
  const rows = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE recipient_id=$1 AND kind=$2",
    [user.user.id, kind],
  );
  return rows.rows[0].n as number;
}
it("a change of meaning during approval restarts the round on a new proposal; a move does not", async () => {
  const c = await circuitCatalog([
    { name: "Métier", validators: [user(reader)], backups: [] },
    { name: "Publication", validators: [user(reader)], backups: [] },
  ]);
  const { id, elementId } = await populated(c);
  const first = await captureVersion(id);
  expect((await decide(id, "approve", reader)).statusCode).toBe(200);
  expect((await readDraft(id)).progress?.stage).toBe(1);
  const asked = await notices(reader, "review.requested");
  // Layout only: the proposal and its approval stand.
  let current = await snapshot(id);
  const moved = moveNode(current.document, elementId, { x: 300, y: 200 });
  expect(
    (await post(id, tx(current.document, moved, current.revision))).statusCode,
  ).toBe(200);
  let draft = await readDraft(id);
  expect(draft.proposal?.id).toBe(first.id);
  expect(draft.progress?.stage).toBe(1);
  // A new label: a new proposal, back to the first step, the validator asked again.
  current = await snapshot(id);
  const renamed = renameNode(current.document, elementId, "Libellé changé");
  expect(
    (await post(id, tx(current.document, renamed, current.revision)))
      .statusCode,
  ).toBe(200);
  draft = await readDraft(id);
  expect(draft.state).toBe("in_approval");
  expect(draft.proposal?.id).not.toBe(first.id);
  expect(draft.progress).toMatchObject({ stage: 0, decisions: [] });
  expect(draft.progress?.contributors).toEqual([owner.user.id]);
  expect(await notices(reader, "review.requested")).toBe(asked + 1);
  const revised = await readVersion(id, draft.proposal!.id);
  expect(revised.events.map((e) => e.action)).toEqual(["capture", "revise"]);
  // The new proposal holds the new label and, once approved, is what gets published.
  expect((await decide(id, "approve", reader)).statusCode).toBe(200);
  expect((await decide(id, "approve", reader)).statusCode).toBe(200);
  const published = (await readDraft(id)).published!;
  expect(
    (await readVersion(id, published.id)).snapshot.document.nodes[0]!.label,
  ).toBe("Libellé changé");
  // A responsibility is a change of meaning too.
  await changeIfCaptured(id);
  await captureVersion(id);
  const proposal = (await readDraft(id)).proposal!.id;
  expect(
    (
      await request(
        owner,
        `/processes/${id}/document/elements/${elementId}/responsibilities`,
        "PUT",
        {
          revision: (
            await request(
              owner,
              `/processes/${id}/document/elements/${elementId}/responsibilities`,
            )
          ).json().revision,
          assignments: [
            { type: "executor", subjectType: "user", subjectId: owner.user.id },
          ],
        },
      )
    ).statusCode,
  ).toBe(200);
  expect((await readDraft(id)).proposal!.id).not.toBe(proposal);
});
async function member(name: string, role: "member" | "viewer") {
  const session = {
    user: {
      id: randomUUID(),
      email: `${name}-${randomUUID()}@scalengi.invalid`,
      displayName: name,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  } as IdentitySession;
  users.push(session);
  expect((await request(session, "/workspace")).statusCode).toBe(200);
  const roles = (await request(owner, "/access-roles")).json().roles as {
    id: string;
    systemKey: string | null;
  }[];
  const added = await request(owner, "/members", "POST", {
    email: session.user.email,
    role: "member",
    accessRoleId: roles.find((r) => r.systemKey === role)!.id,
  });
  expect(added.statusCode, added.body).toBe(200);
  return session;
}
it("a validator who changed the meaning leaves the step to the backup without author_can_validate", async () => {
  const writer = await member("valideur", "member");
  const backup = await member("suppleant", "viewer");
  const c = await circuitCatalog(
    [{ name: "Métier", validators: [user(writer)], backups: [user(backup)] }],
    { authorCanValidate: false },
  );
  for (const [who, permission] of [
    [backup, "view"],
    [writer, "view"],
  ] as const) {
    const granted = await request(owner, `/catalogs/${c}/permissions`, "POST", {
      userId: who.user.id,
      permission,
    });
    expect(granted.statusCode, granted.body).toBe(200);
  }
  const { id, elementId } = await populated(c);
  // The validator may also write this diagram.
  const shared = await request(owner, `/processes/${id}/permissions`, "POST", {
    userId: writer.user.id,
    permission: "edit",
  });
  expect(shared.statusCode, shared.body).toBe(200);
  await captureVersion(id);
  // Before writing, the backup cannot take the step: the validator is there.
  expect((await decide(id, "approve", backup)).statusCode).toBe(403);
  const current = await snapshot(id);
  const renamed = renameNode(
    current.document,
    elementId,
    "Écrit par le valideur",
  );
  const written = await request(
    writer,
    `/processes/${id}/document/transactions`,
    "POST",
    tx(current.document, renamed, current.revision),
  );
  expect(written.statusCode, written.body).toBe(200);
  const refused = await decide(id, "approve", writer);
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("REVIEW_CONTRIBUTOR_CANNOT_VALIDATE");
  expect((await readDraft(id, backup)).progress?.canDecide).toBe(true);
  expect((await decide(id, "approve", backup)).statusCode).toBe(200);
  expect((await readDraft(id)).published).not.toBeNull();
});
it("compares a 500-element diagram in one bounded page", async () => {
  const id = await createProcessFixture();
  await captureVersion(id);
  let current = await snapshot(id);
  for (let batch = 0; batch < 5; batch += 1) {
    let document = current.document;
    for (let i = 0; i < 100; i += 1)
      document = addNode(
        document,
        registry,
        "core:activity",
        { x: (i % 20) * 160, y: (batch * 5 + Math.floor(i / 20)) * 100 },
        `Étape ${batch * 100 + i}`,
      );
    expect(
      (await post(id, tx(current.document, document, current.revision)))
        .statusCode,
    ).toBe(200);
    current = await snapshot(id);
  }
  const started = performance.now();
  const changes = await readChanges(id, owner, "?limit=100");
  const elapsed = performance.now() - started;
  expect(changes.total).toBe(500);
  expect(changes.changes).toHaveLength(100);
  expect(elapsed).toBeLessThan(2000);
}, 60000);
it("rejects draft actions without CSRF and refuses unbounded histories", async () => {
  const id = await createProcessFixture(owner, await circuitCatalog());
  const response = await app.inject({
    url: `/api/v1/processes/${id}/draft/submit`,
    method: "POST",
    headers: {
      cookie: `scalengi_session=${owner.user.id}`,
      origin,
      "x-organization-id": organization,
      "content-type": "application/json",
    },
    payload: JSON.stringify({ requestId: randomUUID() }),
  });
  expect(response.statusCode).toBe(403);
  const proposal = await captureVersion(id);
  await admin.query(
    "UPDATE process_versions SET state_version=200 WHERE org_id=$1 AND id=$2",
    [organization, proposal.id],
  );
  expect((await decide(id, "approve", owner, "", 200)).statusCode).toBe(400);
  await admin.query(
    "UPDATE process_versions SET state_version=2, status='draft', number=1000 WHERE org_id=$1 AND id=$2",
    [organization, proposal.id],
  );
  await changeIfCaptured(id);
  expect(
    (await draftAction(id, "submit", owner, { requestId: randomUUID() })).json()
      .error,
  ).toBe("CAPACITY_REACHED");
});

async function populated(cat = catalog) {
  const id = await createProcessFixture(owner, cat);
  const before = await snapshot(id);
  const document = addNode(
    before.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Historique",
  );
  expect((await post(id, tx(before.document, document, 0))).statusCode).toBe(
    200,
  );
  return { id, elementId: document.nodes[0]!.id };
}
async function restorationInput(
  id: string,
  version: string,
  sessionId?: string,
) {
  const preview = await request(
    owner,
    `/processes/${id}/history/${version}/restore-preview`,
  );
  expect(preview.statusCode, preview.body).toBe(200);
  const heads = preview.json();
  const session =
    sessionId ??
    (
      await request(
        owner,
        `/processes/${id}/document/live/sessions`,
        "POST",
        {},
      )
    ).json().sessionId;
  return {
    requestId: randomUUID(),
    sessionId: session,
    reason: "Reprendre la version examinée",
    documentRevision: heads.documentRevision,
    processVersion: heads.processVersion,
    responsibilityRevision: heads.responsibilityRevision,
    linkRevision: heads.linkRevision,
  };
}
it("links filter target search and historic labels by current rights and enforce tenant, revision and FK integrity", async () => {
  const { id, elementId } = await populated();
  const targetCatalog = (
    await request(owner, "/catalogs", "POST", { name: "Cible confidentielle" })
  ).json().id;
  const named = async (name: string, cat = targetCatalog) => {
    const created = await request(owner, `/catalogs/${cat}/processes`, "POST", {
      name,
      status: "active",
    });
    expect(created.statusCode).toBe(200);
    return created.json().id as string;
  };
  const target = await named("Cible confidentielle A");
  const second = await named("Cible confidentielle B");
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const links = [
    { targetType: "process", targetId: target },
    { targetType: "process", targetId: second },
  ];
  // A catalog is not a link target: the contract refuses it.
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: 0,
        links: [{ targetType: "catalog", targetId: targetCatalog }],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/link-targets?search=Cible&targetType=catalog`,
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 0, links })).statusCode,
  ).toBe(200);
  const copy = await captureVersion(id);
  const hidden = (await request(reader, linkPath)).json();
  expect(hidden.links).toEqual([]);
  expect(hidden.unavailable).toBe(2);
  expect(JSON.stringify(hidden)).not.toContain(target);
  // A reader reads neither the version nor its frozen links.
  expect(
    (await request(reader, `/processes/${id}/history/${copy.id}`)).statusCode,
  ).toBe(403);
  const frozenPath = `/processes/${id}/history/${copy.id}/elements/${elementId}/links`;
  const frozenHidden = await request(reader, frozenPath);
  expect(frozenHidden.statusCode).toBe(403);
  expect(frozenHidden.body).not.toContain(target);
  const frozenOwner = (await request(owner, frozenPath)).json();
  expect(frozenOwner.links).toHaveLength(2);
  expect(frozenOwner.editable).toBe(false);
  const search = (
    await request(
      reader,
      `/processes/${id}/link-targets?search=Cible&targetType=process`,
    )
  ).json();
  expect(search.total).toBe(0);
  expect(search.targets).toEqual([]);
  expect(
    (await request(reader, linkPath, "PUT", { revision: 1, links: [] }))
      .statusCode,
  ).toBe(403);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 0, links: [] }))
      .statusCode,
  ).toBe(409);
  const foreignCatalog = (
    await request(
      outsider,
      "/catalogs",
      "POST",
      { name: "Cible étrangère" },
      foreign,
    )
  ).json().id;
  const foreignProcess = await createProcessFixture(
    outsider,
    foreignCatalog,
    foreign,
  );
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: 1,
        links: [{ targetType: "process", targetId: foreignProcess }],
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        owner,
        `/catalogs/${targetCatalog}/processes/${target}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 1, links })).statusCode,
  ).toBe(200);
  const captured = await readVersion(id, copy.id);
  expect(captured.links).toHaveLength(2);
  expect(captured.version.outdated).toBe(true);
  const ownSearch = (
    await request(
      owner,
      `/processes/${id}/link-targets?targetType=process&search=Cible&limit=1`,
    )
  ).json();
  expect(ownSearch.targets).toHaveLength(1);
  expect(ownSearch.total).toBe(2);
  // A link first chooses a catalog, among those holding diagrams the
  // person can read; the search then stays inside it.
  const scopes = (actor = owner) =>
    request(actor, `/processes/${id}/link-scopes?targetType=process`);
  const owned = (await scopes()).json().scopes;
  expect(owned).toContainEqual({
    id: targetCatalog,
    name: "Cible confidentielle",
    count: 2,
  });
  expect(
    (await scopes(reader))
      .json()
      .scopes.some((scope: { id: string }) => scope.id === targetCatalog),
  ).toBe(false);
  const scoped = (scopeId: string, actor = owner) =>
    request(
      actor,
      `/processes/${id}/link-targets?targetType=process&search=&scopeId=${scopeId}`,
    );
  const inside = (await scoped(targetCatalog)).json();
  expect(inside.total).toBe(2);
  expect(
    inside.targets.every(
      (item: { catalogId: string }) => item.catalogId === targetCatalog,
    ),
  ).toBe(true);
  expect((await scoped(targetCatalog, reader)).json().total).toBe(0);
  expect((await scoped(foreignCatalog)).json().total).toBe(0);
  expect((await scoped("not-an-id")).statusCode).toBe(400);
  expect(
    (
      await request(
        outsider,
        `/processes/${id}/link-scopes`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).not.toBe(200);
});
it("diagram links may open one element of the target, frozen in versions and falling back when it is removed", async () => {
  const { id, elementId } = await populated();
  const { id: target, elementId: targetElement } = await populated();
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  // The element must exist in the target diagram.
  const missing = await request(owner, linkPath, "PUT", {
    revision: 0,
    links: [
      { targetType: "process", targetId: target, targetElementId: "absent" },
    ],
  });
  expect(missing.statusCode).toBe(409);
  expect(missing.json().error).toBe("LINK_TARGET_ELEMENT_UNAVAILABLE");
  const saved = await request(owner, linkPath, "PUT", {
    revision: 0,
    links: [
      {
        targetType: "process",
        targetId: target,
        targetElementId: targetElement,
      },
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().links).toEqual([
    expect.objectContaining({
      targetType: "process",
      targetId: target,
      targetElementId: targetElement,
      targetElementLabel: "Historique",
    }),
  ]);
  // Element labels are only read for targets that pass the diagram rights filter
  // (the hidden-target case is covered by the rights test above).
  const copy = await captureVersion(id);
  const frozen = (
    await request(
      owner,
      `/processes/${id}/history/${copy.id}/elements/${elementId}/links`,
    )
  ).json();
  expect(frozen.links[0].targetElementId).toBe(targetElement);
  // Removing the element in the target keeps the link on the whole diagram.
  const current = await snapshot(target);
  const emptied = {
    ...current.document,
    nodes: current.document.nodes.filter(
      (node: { id: string }) => node.id !== targetElement,
    ),
  };
  expect(
    (await post(target, tx(current.document, emptied, current.revision)))
      .statusCode,
  ).toBe(200);
  const fallback = (await request(owner, linkPath)).json();
  expect(fallback.links[0]).toMatchObject({
    targetId: target,
    targetElementId: targetElement,
    targetElementMissing: true,
  });
  expect(fallback.links[0].targetElementLabel).toBeUndefined();
  // Links without an element keep their former shape.
  const plain = await request(owner, linkPath, "PUT", {
    revision: 1,
    links: [{ targetType: "process", targetId: target }],
  });
  expect(plain.statusCode, plain.body).toBe(200);
  expect(plain.json().links[0].targetElementId).toBeUndefined();
});
it("external links are typed, refused unless they are web addresses, versioned and kept out of public links", async () => {
  const { id, elementId } = await populated();
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const external = (extra: object = {}) => ({
    targetType: "external",
    targetId: randomUUID(),
    label: "Mode opératoire",
    url: "https://docs.example.org/mode-operatoire?v=2#etape",
    ...extra,
  });
  const put = (revision: number, links: object[], actor = owner) =>
    request(actor, linkPath, "PUT", { revision, links });
  for (const refused of [
    external({ url: "javascript:alert(1)" }),
    external({ url: "data:text/html,<script>alert(1)</script>" }),
    external({ url: "ftp://example.org/fichier" }),
    external({ url: "https://user:secret@example.org/" }),
    external({ url: "https://" }),
    external({ url: undefined }),
    external({ label: "  " }),
    external({ targetElementId: elementId }),
    { ...external(), targetType: "process" },
  ])
    expect((await put(0, [refused])).statusCode, JSON.stringify(refused)).toBe(
      400,
    );
  expect(
    (
      await put(
        0,
        Array.from({ length: 11 }, () => external()),
      )
    ).statusCode,
  ).toBe(409);
  const link = external();
  const saved = await put(0, [link]);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toMatchObject({ unavailable: 0, links: [link] });
  expect((await put(1, [], reader)).statusCode).toBe(403);
  const projection = (
    await request(owner, `/processes/${id}/canvas-projection`)
  ).json();
  expect(projection.links).toContainEqual({ ...link, elementId });
  // Frozen with the version; a later correction stays in the draft until published.
  const copy = await captureVersion(id);
  const corrected = { ...link, label: "Mode opératoire, version 3" };
  expect((await put(1, [corrected])).statusCode).toBe(200);
  const frozen = (
    await request(
      owner,
      `/processes/${id}/history/${copy.id}/elements/${elementId}/links`,
    )
  ).json();
  expect(frozen.links).toEqual([link]);
  expect((await readVersion(id, copy.id)).version.outdated).toBe(true);
  // Another organization sees nothing.
  expect(
    (await request(outsider, linkPath, "GET", undefined, foreign)).statusCode,
  ).not.toBe(200);
});
it("a diagram lists its parents: readable elements of other diagrams linking to it", async () => {
  const { id: parent, elementId } = await populated();
  const { id: child, elementId: childElement } = await populated();
  expect(
    (await request(owner, `/processes/${child}/link-sources`)).json(),
  ).toEqual({
    sources: [],
    hidden: 0,
  });
  expect(
    (
      await request(
        owner,
        `/processes/${parent}/document/elements/${elementId}/links`,
        "PUT",
        {
          revision: 0,
          links: [
            {
              targetType: "process",
              targetId: child,
              targetElementId: childElement,
            },
          ],
        },
      )
    ).statusCode,
  ).toBe(200);
  const sources = (
    await request(owner, `/processes/${child}/link-sources`)
  ).json();
  expect(sources.hidden).toBe(0);
  expect(sources.sources).toEqual([
    expect.objectContaining({
      processId: parent,
      elementId,
      elementLabel: "Historique",
      targetElementId: childElement,
    }),
  ]);
  // The parent itself has no parent; a foreign organization sees nothing.
  expect(
    (await request(owner, `/processes/${parent}/link-sources`)).json().sources,
  ).toEqual([]);
  expect(
    (
      await request(
        outsider,
        `/processes/${child}/link-sources`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).not.toBe(200);
});
it("lists a readable parent placed after 200 hidden links (rights before LIMIT, ADR 0011)", async () => {
  const { id: child } = await populated();
  const { id: visible, elementId } = await populated();
  expect(
    (
      await request(
        owner,
        `/processes/${visible}/document/elements/${elementId}/links`,
        "PUT",
        { revision: 0, links: [{ targetType: "process", targetId: child }] },
      )
    ).statusCode,
  ).toBe(200);
  // A diagram of a catalog the reader cannot open, whose name sorts first,
  // holds 200 elements linking to the child.
  const secret = (
    await request(owner, "/catalogs", "POST", { name: "Catalogue privé" })
  ).json().id as string;
  const hiddenProcess = (
    await request(owner, `/catalogs/${secret}/processes`, "POST", {
      name: "A privé",
      status: "active",
    })
  ).json().id as string;
  const blank = await snapshot(hiddenProcess);
  const secretDocument = addNode(
    blank.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Secret",
  );
  expect(
    (await post(hiddenProcess, tx(blank.document, secretDocument, 0)))
      .statusCode,
  ).toBe(200);
  await admin.query(
    `INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,label,position,size,properties)
     SELECT $1,$2,'hidden-'||g,g,'node','core:activity','A '||g,'{"x":0,"y":0}','{"width":10,"height":10}','{}'
     FROM generate_series(1,200) g`,
    [organization, hiddenProcess],
  );
  await admin.query(
    `INSERT INTO modeling_process_links(org_id,process_id,element_id,target_type,target_id,target_process_id)
     SELECT $1,$2,'hidden-'||g,'process',$3,$3 FROM generate_series(1,200) g`,
    [organization, hiddenProcess, child],
  );
  const response = await request(reader, `/processes/${child}/link-sources`);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({
    sources: [expect.objectContaining({ processId: visible, elementId })],
    hidden: 200,
  });
  expect(response.body).not.toContain(hiddenProcess);
  expect(response.body).not.toContain("A privé");
}, 20000);
it("without a workflow a restore is published at once and names its source; administrators remove older versions", async () => {
  const c = (
    await request(owner, "/catalogs", "POST", {
      name: `Sans circuit ${randomUUID().slice(0, 8)}`,
    })
  ).json().id as string;
  await request(owner, `/catalogs/${c}/permissions`, "POST", {
    userId: reader.user.id,
    permission: "edit",
  });
  const { id, elementId } = await populated(c);
  const first = await captureVersion(id);
  const current = await snapshot(id);
  expect(
    (
      await post(
        id,
        tx(
          current.document,
          renameNode(current.document, elementId, "Deuxième"),
          current.revision,
        ),
      )
    ).statusCode,
  ).toBe(200);
  const second = await captureVersion(id);
  const restored = await request(
    owner,
    `/processes/${id}/history/${first.id}/restore`,
    "POST",
    await restorationInput(
      id,
      first.id,
      editors.get(owner.user.id + organization + `/processes/${id}/document`)!
        .id,
    ),
  );
  expect(restored.statusCode, restored.body).toBe(200);
  let history = processHistorySchema.parse(
    (await request(owner, `/processes/${id}/history`)).json(),
  );
  expect(
    history.versions.map((v) => [v.number, v.status, v.restoredFrom]),
  ).toEqual([
    // Number 3 is the internal backup taken before the restore.
    [4, "published", 1],
    [2, "archived", null],
    [1, "archived", null],
  ]);
  expect((await snapshot(id)).document.nodes[0].label).toBe("Historique");
  // Only administrators remove a version, never the one in force.
  const path = (v: string) => `/processes/${id}/history/${v}`;
  expect((await request(reader, path(second.id), "DELETE")).statusCode).toBe(
    403,
  );
  const inForce = history.versions[0]!.id;
  expect((await request(owner, path(inForce), "DELETE")).statusCode).toBe(409);
  const removed = await request(owner, path(second.id), "DELETE");
  expect(removed.statusCode, removed.body).toBe(200);
  history = processHistorySchema.parse(
    (await request(owner, `/processes/${id}/history`)).json(),
  );
  expect(history.versions.map((v) => v.number)).toEqual([4, 1]);
  expect(history.total).toBe(2);
  expect((await request(owner, path(second.id), "DELETE")).statusCode).toBe(
    404,
  );
  // A deleted version is gone for every route: read, compare, restore.
  expect((await request(owner, path(second.id))).statusCode).toBe(404);
  expect(
    (await request(owner, `/processes/${id}/changes?version=${second.id}`))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        owner,
        `${path(second.id)}/restore`,
        "POST",
        await restorationInput(
          id,
          first.id,
          editors.get(
            owner.user.id + organization + `/processes/${id}/document`,
          )!.id,
        ),
      )
    ).statusCode,
  ).toBe(404);
});
it("restores graph, metadata, responsibilities and links atomically with a backup, native peer replay and an idempotent receipt", async () => {
  const { id, elementId } = await populated();
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const target = await createProcessFixture();
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: 0,
        links: [{ targetType: "process", targetId: target }],
      })
    ).statusCode,
  ).toBe(200);
  const rp = `/processes/${id}/document/elements/${elementId}/responsibilities`;
  expect(
    (
      await request(owner, rp, "PUT", {
        revision: 0,
        assignments: [
          { type: "executor", subjectType: "user", subjectId: owner.user.id },
        ],
      })
    ).statusCode,
  ).toBe(200);
  const copy = await captureVersion(id);
  const immutable = await readVersion(id, copy.id);
  const first = await snapshot(id);
  const changed = renameNode(first.document, elementId, "Courant modifié");
  expect(
    (await post(id, tx(first.document, changed, first.revision))).statusCode,
  ).toBe(200);
  const context = (await request(owner, `/processes/${id}/context`)).json();
  expect(
    (
      await request(owner, `/catalogs/${catalog}/processes/${id}`, "PUT", {
        name: "Fiche modifiée",
        version: context.process.version,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 1, links: [] }))
      .statusCode,
  ).toBe(200);
  expect(
    (await request(owner, rp, "PUT", { revision: 1, assignments: [] }))
      .statusCode,
  ).toBe(200);
  const current = await snapshot(id);
  const input = await restorationInput(
    id,
    copy.id,
    editors.get(owner.user.id + organization + `/processes/${id}/document`)!.id,
  );
  const response = await request(
    owner,
    `/processes/${id}/history/${copy.id}/restore`,
    "POST",
    input,
  );
  expect(response.statusCode, response.body).toBe(200);
  const restored = response.json();
  expect(restored.documentRevision).toBe(current.revision + 2);
  expect((await snapshot(id)).document).toEqual(immutable.snapshot.document);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.name,
  ).toBe(immutable.metadata.name);
  expect((await request(owner, rp)).json().direct).toHaveLength(1);
  expect((await request(owner, linkPath)).json().links).toHaveLength(1);
  // The backup is an internal copy: never in force, so not readable in the history.
  expect(
    (
      await request(
        owner,
        `/processes/${id}/history/${restored.backupVersionId}`,
      )
    ).statusCode,
  ).toBe(404);
  const backup = (
    await admin.query(
      "SELECT snapshot, metadata, published_at FROM process_versions WHERE org_id=$1 AND id=$2",
      [organization, restored.backupVersionId],
    )
  ).rows[0];
  expect(backup.snapshot.document).toEqual(current.document);
  expect(backup.metadata.name).toBe("Fiche modifiée");
  expect(backup.published_at).toBeNull();
  const afterCopy = await readVersion(id, copy.id);
  expect(afterCopy.snapshot).toEqual(immutable.snapshot);
  // The copy restored is the version in force: the draft is dropped and nothing new is
  // published, so the copy stays in force with its history unchanged.
  expect(afterCopy.events).toEqual(immutable.events);
  expect(afterCopy.version.status).toBe("published");
  expect((await readDraft(id)).changed).toBe(false);
  const journal = (
    await request(
      owner,
      `/processes/${id}/document/commits?after=${current.revision}`,
    )
  ).json();
  expect(journal.commits).toHaveLength(2);
  let replay = { revision: current.revision, document: current.document };
  for (const commit of journal.commits)
    replay = applyTransaction(
      replay,
      parseTransaction(commit.transaction),
      registry,
    );
  expect(replay.document).toEqual(immutable.snapshot.document);
  await admin.query(
    "UPDATE modeling_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE org_id=$1 AND document_id=$2 AND id=$3",
    [organization, id, input.sessionId],
  );
  const retry = await request(
    owner,
    `/processes/${id}/history/${copy.id}/restore`,
    "POST",
    input,
  );
  expect(retry.statusCode, retry.body).toBe(200);
  expect(retry.json()).toEqual(restored);
  expect((await snapshot(id)).revision).toBe(restored.documentRevision);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/history/${copy.id}/restore`,
        "POST",
        { ...input, reason: "Autre intention" },
      )
    ).statusCode,
  ).toBe(409);
});
it("restoration rejects stale heads, readers, foreign tenants and another tab's lease without creating a backup", async () => {
  const { id, elementId } = await populated();
  const copy = await captureVersion(id);
  const input = await restorationInput(id, copy.id);
  const path = `/processes/${id}/history/${copy.id}/restore`;
  expect((await request(reader, path, "POST", input)).statusCode).toBe(403);
  expect(
    (await request(outsider, path, "POST", input, foreign)).statusCode,
  ).toBe(404);
  expect(
    (await request(owner, path, "POST", { ...input, reason: " " })).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, path, "POST", { ...input, documentRevision: 99 }))
      .statusCode,
  ).toBe(409);
  const other = (
    await request(owner, `/processes/${id}/document/live/sessions`, "POST", {})
  ).json().sessionId;
  expect(
    (
      await request(owner, `/processes/${id}/document/live/${other}`, "POST", {
        sequence: 1,
        presence: { selectedElementIds: [elementId] },
        lockIds: [elementId],
      })
    ).statusCode,
  ).toBe(200);
  // Release the fixture's prior creation lease, then let the other tab acquire a real fenced lease.
  const previous = editors.get(
    owner.user.id + organization + `/processes/${id}/document`,
  )!;
  await request(
    owner,
    `/processes/${id}/document/live/${previous.id}`,
    "POST",
    {
      sequence: ++previous.sequence,
      presence: { selectedElementIds: [] },
      lockIds: [],
    },
  );
  await request(owner, `/processes/${id}/document/live/${other}`, "POST", {
    sequence: 2,
    presence: { selectedElementIds: [elementId] },
    lockIds: [elementId],
  });
  const blocked = await request(owner, path, "POST", input);
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect(blocked.json().error).toBe("RESTORE_EDITOR_BUSY");
  expect((await request(owner, `/processes/${id}/history`)).json().total).toBe(
    1,
  );
  expect((await snapshot(id)).revision).toBe(1);
});
it("keeps moved shape and link texts through saving, versions, restore and public shares", async () => {
  // Modeling 1.0.0 (cc94b9e): labelOffset and labelPosition survive the element table.
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  let drawn = addNode(
    initial.document,
    registry,
    "bpmn:start-event",
    { x: 0, y: 0 },
    "Demande reçue",
  );
  drawn = addNode(drawn, registry, "bpmn:task", { x: 240, y: 0 }, "Traiter");
  drawn = connectNodes(drawn, drawn.nodes[0]!.id, drawn.nodes[1]!.id);
  expect((await post(id, tx(initial.document, drawn, 0))).statusCode).toBe(200);
  const [event, edge] = [drawn.nodes[0]!.id, drawn.edges[0]!.id];
  let moved = moveNodeLabel(drawn, event, { x: 18, y: -42 });
  moved = placeLinkLabel(moved, edge, {
    along: "end",
    beside: true,
    offset: { x: 6, y: -12 },
  });
  expect((await post(id, tx(drawn, moved, 1))).statusCode).toBe(200);
  const saved = await snapshot(id);
  expect(saved.document).toEqual(moved);
  expect(saved.document.nodes[0]!.labelOffset).toEqual({ x: 18, y: -42 });
  expect(saved.document.edges[0]!.labelPosition).toEqual({
    along: "end",
    beside: true,
    offset: { x: 6, y: -12 },
  });
  const rows = await admin.query(
    "SELECT kind,label_offset,label_position FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND (label_offset IS NOT NULL OR label_position IS NOT NULL) ORDER BY kind",
    [organization, id],
  );
  expect(rows.rows).toEqual([
    {
      kind: "edge",
      label_offset: null,
      label_position: { along: "end", beside: true, offset: { x: 6, y: -12 } },
    },
    { kind: "node", label_offset: { x: 18, y: -42 }, label_position: null },
  ]);
  // A version keeps the moved texts; a restore brings them back after a reset.
  const copy = await captureVersion(id);
  expect((await readVersion(id, copy.id)).snapshot.document).toEqual(moved);
  // A public share reads the published copy with its moved texts.
  const share = await request(owner, `/processes/${id}/public-shares`, "POST", {
    expiresInDays: 7,
  });
  expect(share.statusCode, share.body).toBe(200);
  const shared = await app.inject(
    `/api/public/processes/${share.json().token}`,
  );
  expect(shared.statusCode, shared.body).toBe(200);
  expect(shared.json().snapshot.document).toEqual(moved);
  let reset = moveNodeLabel(moved, event, null);
  reset = placeLinkLabel(reset, edge, null);
  expect((await post(id, tx(moved, reset, 2))).statusCode).toBe(200);
  const current = await snapshot(id);
  expect(current.document.nodes[0]!.labelOffset).toBeUndefined();
  expect(current.document.edges[0]!.labelPosition).toBeUndefined();
  const restored = await request(
    owner,
    `/processes/${id}/history/${copy.id}/restore`,
    "POST",
    await restorationInput(
      id,
      copy.id,
      editors.get(owner.user.id + organization + `/processes/${id}/document`)!
        .id,
    ),
  );
  expect(restored.statusCode, restored.body).toBe(200);
  expect((await snapshot(id)).document).toEqual(moved);
  // Out-of-contract positions are refused by the native validation.
  const far = structuredClone(moved);
  far.nodes[0]!.labelOffset = { x: 2001, y: 0 };
  expect((await post(id, tx(moved, far, 4))).statusCode).toBe(400);
});
it("restoration rolls back when a historical subject or disabled library cannot be restored", async () => {
  const { id, elementId } = await populated();
  const rp = `/processes/${id}/document/elements/${elementId}/responsibilities`;
  const role = (
    await request(owner, "/roles", "POST", { name: "Fonction historique" })
  ).json().id;
  await request(owner, rp, "PUT", {
    revision: 0,
    assignments: [{ type: "executor", subjectType: "role", subjectId: role }],
  });
  const copy = await captureVersion(id);
  await request(owner, rp, "PUT", { revision: 1, assignments: [] });
  expect((await request(owner, `/roles/${role}`, "DELETE")).statusCode).toBe(
    200,
  );
  const input = await restorationInput(id, copy.id);
  const response = await request(
    owner,
    `/processes/${id}/history/${copy.id}/restore`,
    "POST",
    input,
  );
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json().error).toBe("RESPONSIBILITY_SUBJECT_UNAVAILABLE");
  expect((await request(owner, `/processes/${id}/history`)).json().total).toBe(
    1,
  );
  expect((await snapshot(id)).revision).toBe(1);
  // A disabled family is rejected after backup construction, exercising rollback of all writes.
  const second = await populated();
  const secondCopy = await captureVersion(second.id);
  const secondInput = await restorationInput(
    second.id,
    secondCopy.id,
    editors.get(
      owner.user.id + organization + `/processes/${second.id}/document`,
    )!.id,
  );
  const cat = (await request(owner, `/catalogs/${catalog}`)).json().catalog;
  const changedCatalog = await request(owner, `/catalogs/${catalog}`, "PUT", {
    name: cat.name,
    version: cat.version,
    libraryKeys: ["bpmn"],
  });
  expect(changedCatalog.statusCode, changedCatalog.body).toBe(200);
  try {
    const rejected = await request(
      owner,
      `/processes/${second.id}/history/${secondCopy.id}/restore`,
      "POST",
      secondInput,
    );
    expect(rejected.statusCode, rejected.body).toBe(403);
    expect(
      (await request(owner, `/processes/${second.id}/history`)).json().total,
    ).toBe(1);
    expect((await snapshot(second.id)).revision).toBe(1);
  } finally {
    const c = (await request(owner, `/catalogs/${catalog}`)).json().catalog;
    await request(owner, `/catalogs/${catalog}`, "PUT", {
      name: c.name,
      version: c.version,
      libraryKeys: [],
    });
  }
});

it("lets a delegated process editor restore without granting governance and rechecks revoked rights on a receipt retry", async () => {
  const { id, elementId } = await populated();
  const copy = await captureVersion(id);
  const prior = editors.get(
    owner.user.id + organization + `/processes/${id}/document`,
  )!;
  await request(owner, `/processes/${id}/document/live/${prior.id}`, "DELETE");
  expect(
    (
      await request(owner, `/processes/${id}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  const heads = (
    await request(reader, `/processes/${id}/history/${copy.id}/restore-preview`)
  ).json();
  expect(heads.editable).toBe(true);
  const sessionId = (
    await request(reader, `/processes/${id}/document/live/sessions`, "POST", {})
  ).json().sessionId;
  const input = {
    requestId: randomUUID(),
    sessionId,
    reason: "Restauration déléguée",
    documentRevision: heads.documentRevision,
    processVersion: heads.processVersion,
    responsibilityRevision: heads.responsibilityRevision,
    linkRevision: heads.linkRevision,
  };
  const path = `/processes/${id}/history/${copy.id}/restore`;
  expect((await request(reader, path, "POST", input)).statusCode).toBe(200);
  expect((await snapshot(id)).document.nodes[0]!.id).toBe(elementId);
  const draft = await readDraft(id, reader);
  expect(draft.editable).toBe(true);
  expect(draft.manageable).toBe(false);
  // The backup kept by the restore is internal: the history lists what was in force.
  expect((await readHistory(id, reader)).total).toBe(1);
  const grant = (await request(owner, `/processes/${id}/permissions`))
    .json()
    .permissions.find((g: { userId: string }) => g.userId === reader.user.id);
  await request(owner, `/processes/${id}/permissions/${grant.id}`, "DELETE");
  expect((await request(reader, path, "POST", input)).statusCode).toBe(403);
  expect((await snapshot(id)).revision).toBe(3);
});

it("copies a sequential circuit, lets any assigned reader decide, and prevents duplicate stage decisions", async () => {
  const steps = [
    { name: "Métier", validators: [user(reader)], backups: [] },
    { name: "Publication", validators: [user(owner)], backups: [] },
  ];
  const c = await circuitCatalog(steps);
  const { id } = await populated(c);
  const configPath = `/catalogs/${c}/validation`;
  expect(
    (
      await request(
        reader,
        configPath,
        "PUT",
        circuitBody({
          ...circuitInput(steps),
          revision: 1,
        }),
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        owner,
        configPath,
        "PUT",
        circuitBody({
          ...circuitInput(steps),
          revision: 0,
        }),
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(outsider, configPath, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  await captureVersion(id);
  // Later config edits do not mutate a submitted circuit.
  expect(
    (
      await request(
        owner,
        configPath,
        "PUT",
        circuitBody({
          ...circuitInput([]),
          enabled: false,
          revision: 1,
        }),
      )
    ).statusCode,
  ).toBe(200);
  const first = await readDraft(id, reader);
  expect(first.progress?.stage).toBe(0);
  expect(first.progress?.steps).toEqual(steps);
  expect(first.progress?.canDecide).toBe(true);
  // The administrator is not named on this step: they may decide it as administrator
  // (ADR 0044), and the proposal does not count as waiting for them.
  const asAdministrator = (await readDraft(id)).progress;
  expect(asAdministrator?.canDecide).toBe(true);
  expect(asAdministrator?.asAdministrator).toBe(true);
  const before = (await readDraft(id)).proposal!.stateVersion;
  const competing = await Promise.all([
    decide(id, "approve", reader, "", before),
    decide(id, "approve", reader, "", before),
  ]);
  const codes = competing.map((r) => r.statusCode).sort();
  expect(codes[0]).toBe(200);
  expect([403, 409]).toContain(codes[1]);
  // Once their stage is decided, the reader no longer reads the proposal.
  expect((await request(reader, `/processes/${id}/draft`)).statusCode).toBe(
    403,
  );
  expect((await readDraft(id)).progress?.decisions).toHaveLength(1);
  expect((await readDraft(id)).state).toBe("in_approval");
  expect((await decide(id, "approve", owner)).statusCode).toBe(200);
  // The last approval publishes.
  const published = await readDraft(id);
  expect(published.state).toBe("in_progress");
  expect(published.published).not.toBeNull();
  expect(
    (await draftAction(id, "publish", reader, { requestId: randomUUID() }))
      .statusCode,
  ).toBe(403);
});

it("resolves current role membership, records rejection, and restarts from the first step on resubmission", async () => {
  const role = (
    await request(owner, "/roles", "POST", { name: "Validation recette" })
  ).json().id;
  const steps = [
    {
      name: "Qualité",
      validators: [{ subjectType: "role", subjectId: role }],
      backups: [],
    },
  ];
  expect(
    (
      await request(owner, `/members/${reader.user.id}`, "PUT", {
        role: "member",
        roleIds: [role],
      })
    ).statusCode,
  ).toBe(200);
  const c = await circuitCatalog(steps);
  const { id } = await populated(c);
  await captureVersion(id);
  expect((await decide(id, "reject", reader, "À corriger")).statusCode).toBe(
    200,
  );
  expect((await readDraft(id)).refusal?.reason).toBe("À corriger");
  // A new proposal starts again from the first step.
  expect(
    (await draftAction(id, "submit", owner, { requestId: randomUUID() }))
      .statusCode,
  ).toBe(200);
  expect((await readDraft(id, reader)).progress?.stage).toBe(0);
  await request(owner, `/members/${reader.user.id}`, "PUT", {
    role: "member",
    roleIds: [],
  });
  const state = (await readDraft(id)).proposal!.stateVersion;
  expect((await decide(id, "approve", reader, "", state)).statusCode).toBe(403);
  // No longer a validator, the reader no longer reads the proposal either.
  expect((await request(reader, `/processes/${id}/draft`)).statusCode).toBe(
    403,
  );
  const removed = [
    {
      name: "Absent",
      validators: [{ subjectType: "user", subjectId: outsider.user.id }],
      backups: [],
    },
  ];
  expect(
    (
      await request(
        owner,
        `/catalogs/${c}/validation`,
        "PUT",
        circuitBody({
          ...circuitInput(removed),
          revision: 1,
        }),
      )
    ).statusCode,
  ).toBe(409);
});

it("shares only a published immutable copy, exposes no business relations, and revokes or expires opaque tokens", async () => {
  const { id, elementId } = await populated();
  const path = `/processes/${id}/public-shares`;
  expect(
    (await request(owner, path, "POST", { expiresInDays: 7 })).statusCode,
  ).toBe(409);
  await captureVersion(id);
  expect(
    (await request(reader, path, "POST", { expiresInDays: 7 })).statusCode,
  ).toBe(403);
  const created = await request(owner, path, "POST", { expiresInDays: 7 });
  expect(created.statusCode, created.body).toBe(200);
  const share = created.json(),
    publicPath = `/api/public/processes/${share.token}`;
  expect(share.token).toMatch(/^[0-9a-f]{64}$/);
  const anonymous = await app.inject(publicPath);
  expect(anonymous.statusCode, anonymous.body).toBe(200);
  const body = anonymous.json();
  expect(Object.keys(body).sort()).toEqual([
    "description",
    "expiresAt",
    "name",
    "snapshot",
    "versionNumber",
  ]);
  expect(body.snapshot.editable).toBe(false);
  expect(body.snapshot.document.nodes[0].id).toBe(elementId);
  // Archiving the entry closes the link, restoring reopens it.
  const status = (
    await admin.query("SELECT status FROM processes WHERE id=$1", [id])
  ).rows[0].status;
  await admin.query("UPDATE processes SET status='archived' WHERE id=$1", [id]);
  expect((await app.inject(publicPath)).statusCode).toBe(404);
  await admin.query("UPDATE processes SET status=$2 WHERE id=$1", [id, status]);
  expect((await app.inject(publicPath)).statusCode).toBe(200);
  const original = body.snapshot.document;
  const live = await snapshot(id);
  await post(
    id,
    tx(
      live.document,
      renameNode(live.document, elementId, "Travail privé"),
      live.revision,
    ),
  );
  expect((await app.inject(publicPath)).json().snapshot.document).toEqual(
    original,
  );
  await captureVersion(id);
  expect((await app.inject(publicPath)).json().snapshot.document).toEqual(
    original,
  );
  expect((await app.inject(publicPath)).json().versionNumber).toBe(
    body.versionNumber,
  );
  const listed = (await request(owner, path)).json();
  expect(JSON.stringify(listed)).not.toContain(share.token);
  const stored = (
    await admin.query(
      "SELECT token_hash FROM process_public_shares WHERE id=$1",
      [share.id],
    )
  ).rows[0].token_hash;
  expect(stored).not.toBe(share.token);
  expect(
    (await request(reader, `${path}/${share.id}`, "DELETE")).statusCode,
  ).toBe(403);
  expect(
    (await request(owner, `${path}/${share.id}`, "DELETE")).statusCode,
  ).toBe(200);
  expect((await app.inject(publicPath)).statusCode).toBe(404);
  const second = (
    await request(owner, path, "POST", { expiresInDays: 1 })
  ).json();
  await admin.query(
    "UPDATE process_public_shares SET expires_at=now()-interval '1 second' WHERE id=$1",
    [second.id],
  );
  expect(
    (await app.inject(`/api/public/processes/${second.token}`)).statusCode,
  ).toBe(404);
  expect(
    (await app.inject(`/api/public/processes/${"f".repeat(64)}`)).statusCode,
  ).toBe(404);
  await database.transaction(reader.user.id, null, async (sql) =>
    expect(
      (await sql.query("SELECT id FROM process_public_shares")).rowCount,
    ).toBe(0),
  );
});

it("projects canvas business data in one authorized batch and hides revoked targets without leaking their labels or identifiers", async () => {
  const empty = await createProcessFixture();
  expect(
    (await request(owner, `/processes/${empty}/canvas-projection`)).json(),
  ).toEqual({
    documentRevision: 0,
    responsibilityRevision: 0,
    linkRevision: 0,
    assignments: [],
    links: [],
  });
  const { id, elementId } = await populated();
  const otherCatalog = (
    await request(owner, "/catalogs", "POST", { name: "Cible privée" })
  ).json().id;
  const target = await createProcessFixture(owner, otherCatalog);
  await request(
    owner,
    `/processes/${id}/document/elements/${elementId}/responsibilities`,
    "PUT",
    {
      revision: 0,
      assignments: [
        { type: "executor", subjectType: "user", subjectId: owner.user.id },
      ],
    },
  );
  await request(
    owner,
    `/processes/${id}/document/elements/${elementId}/links`,
    "PUT",
    { revision: 0, links: [{ targetType: "process", targetId: target }] },
  );
  const path = `/processes/${id}/canvas-projection`;
  const ownerBatch = await request(owner, path);
  expect(ownerBatch.statusCode, ownerBatch.body).toBe(200);
  expect(ownerBatch.json().links[0].targetId).toBe(target);
  expect(ownerBatch.json().assignments).toHaveLength(1);
  const readerBatch = await request(reader, path);
  expect(readerBatch.statusCode, readerBatch.body).toBe(200);
  expect(readerBatch.json().links).toHaveLength(0);
  expect(readerBatch.body).not.toContain(target);
  const grant = await request(
    owner,
    `/processes/${target}/permissions`,
    "POST",
    {
      userId: reader.user.id,
      permission: "view",
    },
  );
  expect(grant.statusCode, grant.body).toBe(200);
  expect((await request(reader, path)).json().links[0].targetId).toBe(target);
  const grantId = (
    await request(owner, `/processes/${target}/permissions`)
  ).json().permissions[0].id;
  expect(
    (
      await request(
        owner,
        `/processes/${target}/permissions/${grantId}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  expect((await request(reader, path)).json().links).toHaveLength(0);
  expect(
    (await request(outsider, path, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  expect(ownerBatch.json().documentRevision).toBe(
    (await snapshot(id)).revision,
  );
});
// The Core edition has no extension to attach anything to restored elements.
it.skipIf(
  process.env["SCALENGI_CORE_EDITION"] === "1" ||
    process.env["SCALENGI_BASE_EDITION"] === "1",
)(
  "keeps the indicators of surviving elements across a restore, in process or through a durable event",
  async () => {
    const { id, elementId } = await populated();
    const variable = randomUUID(),
      binding = randomUUID();
    const target = { kind: "element", processId: id, elementId };
    const bindings = async () =>
      (
        (await request(owner, "/telemetry/context", "POST", target)).json()
          .bindings as { id: string }[]
      ).map((item) => item.id);
    try {
      expect(
        (
          await request(owner, `/variables/${variable}`, "PUT", {
            definition: {
              id: variable,
              name: "Indicateur restauré",
              description: "",
              unit: "%",
              visibility: "organization",
              freshForSeconds: 60,
            },
            expectedVersion: null,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await request(owner, `/telemetry/bindings/${binding}`, "PUT", {
            target,
            variableId: variable,
          })
        ).statusCode,
      ).toBe(200);
      const copy = await captureVersion(id);
      const first = await snapshot(id);
      expect(
        (
          await post(
            id,
            tx(
              first.document,
              renameNode(first.document, elementId, "Après la version"),
              first.revision,
            ),
          )
        ).statusCode,
      ).toBe(200);
      expect(await bindings()).toEqual([binding]);
      const restored = await request(
        owner,
        `/processes/${id}/history/${copy.id}/restore`,
        "POST",
        await restorationInput(
          id,
          copy.id,
          editors.get(
            owner.user.id + organization + `/processes/${id}/document`,
          )!.id,
        ),
      );
      expect(restored.statusCode, restored.body).toBe(200);
      // Behind the gateway the association comes back with the event, shortly after commit.
      await expect.poll(bindings, { timeout: 10000 }).toEqual([binding]);
    } finally {
      for (const table of ["variable_current", "variable_definitions"])
        await admin.query(`DELETE FROM ${table} WHERE org_id=$1`, [
          organization,
        ]);
    }
  },
);

it("links elements to inventory objects, lists their occurrences and follows rights, deletion and restores", async () => {
  const { id, elementId } = await populated();
  const inventory = randomUUID(),
    mes = randomUUID(),
    erp = randomUUID();
  const definition = {
    id: inventory,
    name: "Applications",
    description: "",
    icon: "boxes",
    color: "#2563eb",
    attributes: [
      {
        id: randomUUID(),
        key: "title",
        label: "Titre",
        type: "text",
        required: true,
      },
    ],
  };
  const created = await request(owner, `/inventories/${inventory}`, "PUT", {
    definition,
    expectedVersion: null,
  });
  expect(created.statusCode, created.body).toBe(200);
  for (const [key, title] of [
    [mes, "MES Atelier"],
    [erp, "ERP Groupe"],
  ] as const)
    expect(
      (
        await request(
          owner,
          `/inventories/${inventory}/objects/${key}`,
          "PUT",
          {
            values: { title },
            expectedVersion: null,
          },
        )
      ).statusCode,
    ).toBe(200);
  // Objects are searched by title or by the name of their inventory.
  const search = (query: string, actor = owner) =>
    request(
      actor,
      `/processes/${id}/link-targets?targetType=inventory&search=${encodeURIComponent(query)}`,
    );
  expect((await search("mes")).json().targets).toEqual([
    {
      targetType: "inventory",
      targetId: mes,
      label: "MES Atelier",
      inventoryId: inventory,
      inventoryName: "Applications",
    },
  ]);
  expect((await search("applic")).json().total).toBe(2);
  // Any inventory holding objects is offered, then searched alone.
  const inventoryScopes = (
    await request(owner, `/processes/${id}/link-scopes?targetType=inventory`)
  ).json().scopes;
  expect(inventoryScopes).toContainEqual({
    id: inventory,
    name: "Applications",
    count: 2,
  });
  const inInventory = (
    await request(
      owner,
      `/processes/${id}/link-targets?targetType=inventory&scopeId=${inventory}`,
    )
  ).json();
  expect(inInventory.total).toBe(2);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/link-targets?targetType=inventory&scopeId=${randomUUID()}`,
      )
    ).json().total,
  ).toBe(0);

  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const saved = await request(owner, linkPath, "PUT", {
    revision: 0,
    links: [
      { targetType: "inventory", targetId: mes },
      { targetType: "inventory", targetId: erp },
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(
    saved
      .json()
      .links.map((l: { label: string }) => l.label)
      .sort(),
  ).toEqual(["ERP Groupe", "MES Atelier"]);
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: saved.json().revision,
        links: [{ targetType: "inventory", targetId: randomUUID() }],
      })
    ).json().error,
  ).toBe("LINK_TARGET_UNAVAILABLE");
  const projection = (
    await request(owner, `/processes/${id}/canvas-projection`)
  ).json();
  expect(
    projection.links.filter(
      (l: { targetType: string }) => l.targetType === "inventory",
    ),
  ).toHaveLength(2);

  // The object knows the diagrams it appears in.
  const occurrencesPath = `/inventories/${inventory}/objects/${mes}/occurrences`;
  expect((await request(owner, occurrencesPath)).json()).toEqual({
    occurrences: [
      expect.objectContaining({
        processId: id,
        elementId,
        elementLabel: "Historique",
      }),
    ],
    hidden: 0,
  });
  expect(
    (
      await request(
        owner,
        `/inventories/${randomUUID()}/objects/${mes}/occurrences`,
      )
    ).statusCode,
  ).toBe(404);

  // Without inventory.read the links are hidden like any unavailable target.
  expect((await request(reader, linkPath)).json().links).toHaveLength(2);
  const blind = (
    await request(owner, "/access-roles", "POST", {
      name: "Lecteur sans inventaire",
      permissions: ["process.read"],
    })
  ).json().id as string;
  const member = (accessRoleId: string | null) =>
    request(owner, `/members/${reader.user.id}`, "PUT", {
      role: "member",
      accessRoleId,
      roleIds: [],
    });
  expect((await member(blind)).statusCode).toBe(200);
  const hidden = (await request(reader, linkPath)).json();
  expect(hidden.links).toEqual([]);
  expect(hidden.unavailable).toBe(2);
  expect(JSON.stringify(hidden)).not.toContain(mes);
  expect((await search("mes", reader)).statusCode).toBe(403);
  expect((await request(reader, occurrencesPath)).statusCode).toBe(403);
  expect((await member(null)).statusCode).toBe(200);
  expect(
    (await request(owner, `/access-roles/${blind}`, "DELETE")).statusCode,
  ).toBe(200);

  // Without process.read the diagrams are only counted, never named.
  const noDiagrams = (
    await request(owner, "/access-roles", "POST", {
      name: "Inventaire sans schémas",
      permissions: ["inventory.read"],
    })
  ).json().id as string;
  expect((await member(noDiagrams)).statusCode).toBe(200);
  const counted = await request(reader, occurrencesPath);
  expect(counted.statusCode, counted.body).toBe(200);
  expect(counted.json()).toEqual({ occurrences: [], hidden: 1 });
  expect(counted.body).not.toContain("Historique");
  expect(counted.body).not.toContain(id);
  expect((await member(null)).statusCode).toBe(200);
  expect(
    (await request(owner, `/access-roles/${noDiagrams}`, "DELETE")).statusCode,
  ).toBe(200);

  // Deleting an object removes its links; a restore drops links to deleted objects.
  const copy = await captureVersion(id);
  const current = (
    await request(owner, `/inventories/${inventory}/objects/${erp}`)
  ).json();
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/objects/${erp}`,
        "DELETE",
        {
          expectedVersion: current.version,
        },
      )
    ).statusCode,
  ).toBe(200);
  const remaining = (await request(owner, linkPath)).json();
  expect(remaining.links.map((l: { label: string }) => l.label)).toEqual([
    "MES Atelier",
  ]);
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: remaining.revision,
        links: [],
      })
    ).statusCode,
  ).toBe(200);
  const preview = (
    await request(owner, `/processes/${id}/history/${copy.id}/restore-preview`)
  ).json();
  expect(preview.issues).not.toContain("LINK_TARGET_UNAVAILABLE");
  const restored = await request(
    owner,
    `/processes/${id}/history/${copy.id}/restore`,
    "POST",
    await restorationInput(id, copy.id),
  );
  expect(restored.statusCode, restored.body).toBe(200);
  expect(
    (await request(owner, linkPath))
      .json()
      .links.map((l: { label: string }) => l.label),
  ).toEqual(["MES Atelier"]);
});

it("linked objects without the Inventories area, and inventories chosen per catalogue", async () => {
  const { id, elementId } = await populated();
  const apps = randomUUID(),
    sites = randomUUID(),
    crm = randomUUID(),
    plant = randomUUID();
  for (const [inventory, name, object, title] of [
    [apps, "Applications 123", crm, "CRM 123"],
    [sites, "Sites 123", plant, "Usine 123"],
  ] as const) {
    const saved = await request(owner, `/inventories/${inventory}`, "PUT", {
      definition: {
        id: inventory,
        name,
        description: "",
        icon: "boxes",
        color: "#2563eb",
        attributes: [
          {
            id: randomUUID(),
            key: "title",
            label: "Titre",
            type: "text",
            required: true,
          },
        ],
      },
      expectedVersion: null,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      (
        await request(
          owner,
          `/inventories/${inventory}/objects/${object}`,
          "PUT",
          {
            values: { title },
            expectedVersion: null,
          },
        )
      ).statusCode,
    ).toBe(200);
  }
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const both = await request(owner, linkPath, "PUT", {
    revision: (await request(owner, linkPath)).json().revision,
    links: [
      { targetType: "inventory", targetId: crm },
      { targetType: "inventory", targetId: plant },
    ],
  });
  expect(both.statusCode, both.body).toBe(200);

  // 1. Without inventory.browse the area is refused, linked objects stay visible.
  const business = (
    await request(owner, "/access-roles", "POST", {
      name: "Métier sans inventaires",
      permissions: ["process.read", "inventory.read"],
    })
  ).json().id as string;
  const assign = (accessRoleId: string | null) =>
    request(owner, `/members/${reader.user.id}`, "PUT", {
      role: "member",
      accessRoleId,
      roleIds: [],
    });
  expect((await assign(business)).statusCode).toBe(200);
  const seen = (await request(reader, linkPath)).json();
  expect(seen.links.map((l: { label: string }) => l.label).sort()).toEqual([
    "CRM 123",
    "Usine 123",
  ]);
  expect(seen.unavailable).toBe(0);
  // The inventory types stay readable: they describe the fields of a linked object.
  expect((await request(reader, "/inventories")).statusCode).toBe(200);
  expect(
    (await request(reader, `/inventories/${apps}/objects`)).statusCode,
  ).toBe(403);
  expect(
    (await request(reader, `/inventories/${apps}/list-views`)).statusCode,
  ).toBe(403);
  expect((await request(reader, "/inventory/export")).statusCode).toBe(403);
  const detail = await request(reader, `/inventories/${apps}/objects/${crm}`);
  expect(detail.statusCode, detail.body).toBe(200);
  expect(
    (await request(reader, `/inventories/${apps}/objects/${crm}/occurrences`))
      .statusCode,
  ).toBe(200);
  expect((await assign(null)).statusCode).toBe(200);
  expect(
    (await request(owner, `/access-roles/${business}`, "DELETE")).statusCode,
  ).toBe(200);
  // The same for one inventory: "links only" keeps the name on the element and closes the
  // list, even to someone who browses inventories.
  const linksOnly = (value: boolean) =>
    request(owner, `/inventories/${apps}/access`, "PUT", {
      restricted: false,
      linksOnly: value,
    });
  const objectList = () => request(reader, `/inventories/${apps}/objects`);
  expect((await objectList()).statusCode).toBe(200);
  expect((await linksOnly(true)).statusCode).toBe(200);
  expect((await objectList()).statusCode).toBe(404);
  expect(
    (await request(reader, linkPath))
      .json()
      .links.map((l: { label: string }) => l.label)
      .sort(),
  ).toEqual(["CRM 123", "Usine 123"]);
  expect((await linksOnly(false)).statusCode).toBe(200);

  // 2. The catalogue keeps only the Applications inventory.
  const setScope = async (inventoryIds: string[] | null) => {
    const current = (await request(owner, `/catalogs/${catalog}`)).json()
      .catalog;
    const saved = await request(owner, `/catalogs/${catalog}`, "PUT", {
      name: current.name,
      description: current.description,
      icon: current.icon,
      libraryKeys: current.libraryKeys,
      levelLabels: current.levelLabels,
      childrenTitle: current.childrenTitle,
      showNumbering: current.showNumbering,
      version: current.version,
      inventoryIds,
    });
    expect(saved.statusCode, saved.body).toBe(200);
  };
  await setScope([apps]);
  expect(
    (await request(owner, `/catalogs/${catalog}`)).json().catalog.inventoryIds,
  ).toEqual([apps]);
  const scoped = (await request(owner, linkPath)).json();
  expect(scoped.links.map((l: { label: string }) => l.label)).toEqual([
    "CRM 123",
  ]);
  expect(scoped.unavailable).toBe(0);
  const scopes = (
    await request(owner, `/processes/${id}/link-scopes?targetType=inventory`)
  ).json().scopes;
  expect(scopes.map((s: { id: string }) => s.id)).toEqual([apps]);
  const targets = (
    await request(
      owner,
      `/processes/${id}/link-targets?targetType=inventory&search=123`,
    )
  ).json();
  expect(targets.targets.map((t: { targetId: string }) => t.targetId)).toEqual([
    crm,
  ]);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/link-targets?targetType=inventory&scopeId=${sites}`,
      )
    ).json().total,
  ).toBe(0);
  const projection = (
    await request(owner, `/processes/${id}/canvas-projection`)
  ).json();
  expect(
    projection.links
      .filter((l: { targetType: string }) => l.targetType === "inventory")
      .map((l: { targetId: string }) => l.targetId),
  ).toEqual([crm]);
  // Linking an object of another inventory is refused.
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: scoped.revision,
        links: [
          { targetType: "inventory", targetId: crm },
          { targetType: "inventory", targetId: plant },
        ],
      })
    ).json().error,
  ).toBe("LINK_TARGET_UNAVAILABLE");
  // Saving the visible links keeps the hidden one; it comes back with every inventory.
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: scoped.revision,
        links: [{ targetType: "inventory", targetId: crm }],
      })
    ).statusCode,
  ).toBe(200);
  await setScope(null);
  expect(
    (await request(owner, `/catalogs/${catalog}`)).json().catalog.inventoryIds,
  ).toBeNull();
  expect(
    (await request(owner, linkPath))
      .json()
      .links.map((l: { label: string }) => l.label)
      .sort(),
  ).toEqual(["CRM 123", "Usine 123"]);

  // Deleting a linked object removes its link and gives the diagram a new link
  // revision, so its versions see the change.
  const before = (await request(owner, linkPath)).json().revision as number;
  const gone = (
    await request(owner, `/inventories/${sites}/objects/${plant}`)
  ).json();
  expect(
    (
      await request(owner, `/inventories/${sites}/objects/${plant}`, "DELETE", {
        expectedVersion: gone.version,
      })
    ).statusCode,
  ).toBe(200);
  const after = (await request(owner, linkPath)).json();
  expect(after.revision).toBe(before + 1);
  expect(after.links.map((l: { label: string }) => l.label)).toEqual([
    "CRM 123",
  ]);
});

it("a catalogue narrows an inventory to a shared list view, and opens it to its members", async () => {
  const { id, elementId } = await populated();
  const apps = randomUUID(),
    business = randomUUID(),
    technical = randomUUID(),
    view = randomUUID();
  const attributes = [
    { key: "title", label: "Titre", type: "text", required: true },
    { key: "business", label: "Métier", type: "boolean", required: false },
  ].map((attribute) => ({ id: randomUUID(), ...attribute }));
  const definition = {
    id: apps,
    name: "Applications 77",
    description: "",
    icon: "boxes",
    color: "#2563eb",
    attributes,
  };
  const put = async (path: string, body: unknown, user = owner) =>
    request(user, path, "PUT", body);
  const ok = async (path: string, body: unknown) => {
    const saved = await put(path, body);
    expect(saved.statusCode, saved.body).toBe(200);
    return saved.json();
  };
  const type = await ok(`/inventories/${apps}`, {
    definition,
    expectedVersion: null,
  });
  for (const [object, title, isBusiness] of [
    [business, "CRM 77", true],
    [technical, "Antivirus 77", false],
  ] as const)
    await ok(`/inventories/${apps}/objects/${object}`, {
      values: { title, business: isBusiness },
      expectedVersion: null,
    });
  const settings = {
    filters: [{ field: "business", op: "is", value: true }],
    match: "all",
    sort: [],
    columns: [],
  };
  const saveView = (visibility: string, expectedVersion: number | null) =>
    put(`/inventories/${apps}/list-views/${view}`, {
      name: "Applications métier",
      visibility,
      settings,
      expectedVersion,
    });
  expect((await saveView("private", null)).statusCode).toBe(200);
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const links = async (user = owner) => (await request(user, linkPath)).json();
  const link = async (targets: string[]) =>
    put(linkPath, {
      revision: (await links()).revision,
      links: targets.map((targetId) => ({ targetType: "inventory", targetId })),
    });
  expect((await link([business, technical])).statusCode).toBe(200);

  const read = async () =>
    (await request(owner, `/catalogs/${catalog}`)).json().catalog;
  const save = async (change: object, user = owner) => {
    const current = await read();
    return put(
      `/catalogs/${catalog}`,
      {
        name: current.name,
        description: current.description,
        icon: current.icon,
        libraryKeys: current.libraryKeys,
        levelLabels: current.levelLabels,
        childrenTitle: current.childrenTitle,
        showNumbering: current.showNumbering,
        version: current.version,
        ...change,
      },
      user,
    );
  };
  const scope = { inventoryId: apps, listViewId: view, browsable: false };
  // Only a view shared with the organization makes a scope, once per inventory.
  expect((await save({ inventoryScopes: [scope] })).json().error).toBe(
    "INVENTORY_SCOPE_UNAVAILABLE",
  );
  expect((await saveView("organization", 1)).statusCode).toBe(200);
  expect(
    (await save({ inventoryScopes: [scope, { inventoryId: apps }] }))
      .statusCode,
  ).toBe(400);
  const scoped = await save({ inventoryScopes: [scope] });
  expect(scoped.statusCode, scoped.body).toBe(200);
  expect(await read()).toMatchObject({
    inventoryIds: [apps],
    inventoryScopes: [scope],
  });
  // An API client that only knows inventoryIds keeps the scope of what stays.
  expect((await save({ inventoryIds: [apps] })).statusCode).toBe(200);
  expect((await save({})).statusCode).toBe(200);
  expect((await read()).inventoryScopes).toEqual([scope]);

  // The picker offers the business applications only, and the server refuses the others.
  const picker = (user = owner) =>
    request(user, `/processes/${id}/link-targets?targetType=inventory`);
  const names = (response: { json(): { targets: { label: string }[] } }) =>
    response.json().targets.map((t) => t.label);
  const offered = await picker();
  expect(names(offered)).toEqual(["CRM 77"]);
  expect(offered.json().total).toBe(1);
  expect(
    (
      await request(owner, `/processes/${id}/link-scopes?targetType=inventory`)
    ).json().scopes,
  ).toEqual([{ id: apps, name: "Applications 77", count: 1 }]);
  const refused = await link([business, technical]);
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("LINK_TARGET_UNAVAILABLE");
  // The link already there is hidden, not counted, and survives a save.
  const shown = await links();
  expect(shown.links.map((l: { label: string }) => l.label)).toEqual([
    "CRM 77",
  ]);
  expect(shown.unavailable).toBe(0);
  expect((await link([])).statusCode).toBe(200);
  expect((await links()).links).toEqual([]);
  expect((await link([business])).statusCode).toBe(200);
  expect((await save({ inventoryIds: null })).statusCode).toBe(200);
  expect((await read()).inventoryScopes).toBeNull();
  expect(
    (await links()).links.map((l: { label: string }) => l.label).sort(),
  ).toEqual(["Antivirus 77", "CRM 77"]);

  // A view a catalogue relies on is neither deleted nor made private.
  expect((await save({ inventoryScopes: [scope] })).statusCode).toBe(200);
  expect(
    (
      await request(
        owner,
        `/inventories/${apps}/list-views/${view}`,
        "DELETE",
        { expectedVersion: 2 },
      )
    ).json().error,
  ).toBe("LIST_VIEW_IN_USE");
  expect((await saveView("private", 2)).json().error).toBe("LIST_VIEW_IN_USE");

  // A reader without the Inventories area lists the scope from the catalogue, once open.
  const role = (
    await request(owner, "/access-roles", "POST", {
      name: "Lecteur de catalogue 77",
      permissions: ["process.read", "inventory.read", "catalog.configure"],
    })
  ).json().id as string;
  const assign = (accessRoleId: string | null) =>
    put(`/members/${reader.user.id}`, {
      role: "member",
      accessRoleId,
      roleIds: [],
    });
  expect((await assign(role)).statusCode).toBe(200);
  const listed = () =>
    request(reader, `/catalogs/${catalog}/inventory-objects`);
  const opened = async () =>
    (await request(reader, `/catalogs/${catalog}/inventory-scopes`)).json()
      .scopes;
  expect(names(await listed())).toEqual([]);
  expect(await opened()).toEqual([]);
  // Searching objects to link is for the people who edit the diagram.
  expect((await picker(reader)).statusCode).toBe(403);
  const browsable = { ...scope, browsable: true };
  expect((await save({ inventoryScopes: [browsable] })).statusCode).toBe(200);
  expect(names(await listed())).toEqual(["CRM 77"]);
  expect(await opened()).toEqual([
    { id: apps, name: "Applications 77", count: 1 },
  ]);
  expect(
    names(
      await request(
        reader,
        `/catalogs/${catalog}/inventory-objects?search=antivirus`,
      ),
    ),
  ).toEqual([]);
  expect(
    (await request(reader, `/inventories/${apps}/objects`)).statusCode,
  ).toBe(403);

  // "Links only" closes the catalogue's list too; only an administrator opens it again.
  await ok(`/inventories/${apps}/access`, {
    restricted: false,
    linksOnly: true,
  });
  expect((await read()).inventoryScopes).toEqual([scope]);
  expect(names(await listed())).toEqual([]);
  const grant = await request(
    owner,
    `/catalogs/${catalog}/permissions`,
    "POST",
    { userId: reader.user.id, roleId: null, permission: "manage" },
  );
  expect(grant.statusCode, grant.body).toBeLessThan(300);
  expect(
    (await save({ inventoryScopes: [browsable] }, reader)).json().error,
  ).toBe("ADMIN_ROLE_REQUIRED");
  expect((await save({ inventoryScopes: [browsable] })).statusCode).toBe(200);
  expect(names(await listed())).toEqual(["CRM 77"]);
  // Widening what is listed is the same decision.
  expect(
    (
      await save(
        { inventoryScopes: [{ ...browsable, listViewId: null }] },
        reader,
      )
    ).json().error,
  ).toBe("ADMIN_ROLE_REQUIRED");

  // A filter that no longer fits the type of its attribute lets nothing through.
  await ok(`/inventories/${apps}`, {
    definition: {
      ...definition,
      attributes: [attributes[0], { ...attributes[1], type: "text" }],
    },
    expectedVersion: type.version,
  });
  expect(names(await picker())).toEqual([]);
  expect((await links()).links).toEqual([]);
  expect((await save({ inventoryScopes: null })).statusCode).toBe(200);
  expect((await links()).links).toHaveLength(2);
  expect((await assign(null)).statusCode).toBe(200);
});
