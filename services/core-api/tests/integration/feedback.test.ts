import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { type IdentitySession } from "@scalengi/contracts";
import {
  feedbackPageSchema,
  feedbackDetailSchema,
  feedbackSummarySchema,
  feedbackReportPreviewSchema,
} from "@scalengi/contracts/extensions";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
import {
  addNode,
  createRegistryFromLibraries,
  type DiagramDocument,
} from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
const database = createDatabase(process.env["TEST_DATABASE_URL"]!);
const admin = new pg.Pool({
  connectionString: process.env["TEST_ADMIN_DATABASE_URL"]!,
});
const users = ["owner", "reader", "stranger"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const deps = {
  database,
  origin: "http://localhost",
  identity: {
    async session(cookie: string) {
      const u = users.find((u) => cookie === `scalengi_session=${u.user.id}`);
      if (!u) throw new FixtureIdentityError(401, "UNAUTHORIZED");
      return u;
    },
  },
};
const app = await createApp({}, deps);
let org: string,
  foreign: string,
  catalog: string,
  processId: string,
  privateProcess: string;
async function req(
  path: string,
  method = "GET",
  payload?: unknown,
  user = users[0]!,
  organization = org,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin: "http://localhost",
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}
async function create(
  content = "Un retour utile",
  elementId: string | null = "node-a",
  user = users[1]!,
) {
  const input = { id: randomUUID(), processId, elementId, content };
  const response = await req("/feedbacks", "POST", input, user);
  expect(response.statusCode, response.body).toBe(200);
  return input;
}
async function detail(id: string, user = users[0]!) {
  const r = await req(`/feedbacks/${id}`, "GET", undefined, user);
  expect(r.statusCode, r.body).toBe(200);
  return feedbackDetailSchema.parse(r.json());
}
beforeAll(async () => {
  for (const u of users)
    expect((await req("/workspace", "GET", undefined, u, "")).statusCode).toBe(
      200,
    );
  org = (
    await req(
      "/organizations",
      "POST",
      { name: "Feedback test", metamodel: "empty" },
      users[0]!,
      "",
    )
  ).json().id;
  foreign = (
    await req(
      "/organizations",
      "POST",
      { name: "Other feedbacks", metamodel: "empty" },
      users[2]!,
      "",
    )
  ).json().id;
  await req("/members", "POST", {
    email: users[1]!.user.email,
    role: "member",
    roleIds: [],
  });
  catalog = (
    await req("/catalogs", "POST", {
      name: "Terrain",
      description: "",
      icon: "Folder",
      libraryKeys: ["diagram"],
    })
  ).json().id;
  let document: DiagramDocument = {
    schemaVersion: 1,
    id: randomUUID(),
    title: "Accueil",
    nodes: [],
    edges: [],
  };
  document = addNode(
    document,
    createRegistryFromLibraries(bundledLibraries),
    "core:activity",
    { x: 100, y: 100 },
    "Réception",
  );
  document.nodes[0]!.id = "node-a";
  const imported = await req(`/catalogs/${catalog}/processes/import`, "POST", {
    requestId: randomUUID(),
    name: "Demandes",
    document,
  });
  expect(imported.statusCode, imported.body).toBe(200);
  processId = imported.json().id;
  // Readers see Actif entries, not Brouillon ones.
  const record = (await req(`/processes/${processId}/context`)).json().process;
  expect(
    (
      await req(`/catalogs/${catalog}/processes/${processId}`, "PUT", {
        name: record.name,
        description: record.description,
        categoryId: record.categoryId,
        status: "active",
        version: record.version,
      })
    ).statusCode,
  ).toBe(200);
  privateProcess = (
    await req(`/catalogs/${catalog}/processes`, "POST", {
      name: "Privé",
      description: "",
      categoryId: null,
      status: "draft",
    })
  ).json().id;
  await req(`/processes/${processId}/permissions`, "POST", {
    userId: users[1]!.user.id,
    roleId: null,
    permission: "view",
  });
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "saved_reports",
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
      [[org, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});
it("lets a process reader comment without touching the graph and replays concurrent retries", async () => {
  const before = (await req(`/processes/${processId}/document`)).json();
  const input = await create("Commentaire idempotent");
  const attempts = await Promise.all([
    req("/feedbacks", "POST", input, users[1]!),
    req("/feedbacks", "POST", input, users[1]!),
  ]);
  for (const a of attempts) expect(a.json()).toEqual({ id: input.id });
  expect(
    (
      await req(
        "/feedbacks",
        "POST",
        { ...input, content: "Autre contenu" },
        users[1]!,
      )
    ).statusCode,
  ).toBe(409);
  const d = await detail(input.id, users[1]!);
  expect(d).toMatchObject({
    canClassify: false,
    canModerate: false,
    targetAvailable: true,
    thread: { elementId: "node-a", elementLabel: "Réception", replyCount: 0 },
  });
  expect(d.messages).toHaveLength(1);
  expect((await req(`/processes/${processId}/document`)).json()).toEqual(
    before,
  );
  const s = await req(`/processes/${processId}/feedback-summary`);
  expect(feedbackSummarySchema.parse(s.json()).counts).toContainEqual({
    elementId: "node-a",
    count: 1,
  });
});
it("preserves global scope, nested replies and resolves a quoted reply to its thread", async () => {
  const root = await create("Commentaire global", null);
  const reply = {
    id: randomUUID(),
    parentId: root.id,
    content: "Première réponse",
  };
  expect(
    (await req(`/feedbacks/${root.id}/replies`, "POST", reply, users[1]!))
      .statusCode,
  ).toBe(200);
  const child = {
    id: randomUUID(),
    parentId: reply.id,
    content: "Réponse imbriquée",
  };
  expect(
    (await req(`/feedbacks/${root.id}/replies`, "POST", child, users[0]!))
      .statusCode,
  ).toBe(200);
  const d = await detail(child.id);
  expect(d.thread.id).toBe(root.id);
  expect(d.thread.replyCount).toBe(2);
  expect(d.thread.elementId).toBeNull();
  expect(d.messages.map((m) => m.parentId)).toEqual([null, root.id, reply.id]);
  expect(
    (
      await req(
        `/feedbacks/${root.id}/messages/${reply.id}`,
        "DELETE",
        undefined,
        users[1]!,
      )
    ).statusCode,
  ).toBe(409);
  const other = await create();
  expect(
    (
      await req(`/feedbacks/${root.id}/replies`, "POST", {
        id: randomUUID(),
        parentId: other.id,
        content: "Wrong thread",
      })
    ).statusCode,
  ).toBe(404);
});
it("votes are desired state; classification and moderation use distinct rights and optimistic versions", async () => {
  const root = await create();
  for (const vote of ["up", "up", "down", null]) {
    const r = await req(
      `/feedbacks/${root.id}/vote`,
      "PUT",
      { vote },
      users[1]!,
    );
    expect(r.statusCode, r.body).toBe(200);
    const d = await detail(root.id, users[1]!);
    expect(d.thread.userVote).toBe(vote);
    expect(d.thread.upvotes).toBe(vote === "up" ? 1 : 0);
    expect(d.thread.downvotes).toBe(vote === "down" ? 1 : 0);
  }
  const input = {
    expectedVersion: 1,
    status: "resolved",
    highlighted: true,
    archived: true,
  };
  expect(
    (await req(`/feedbacks/${root.id}/treatment`, "PUT", input, users[1]!))
      .statusCode,
  ).toBe(403);
  expect(
    (await req(`/feedbacks/${root.id}/treatment`, "PUT", input)).statusCode,
  ).toBe(200);
  expect(
    (await req(`/feedbacks/${root.id}/treatment`, "PUT", input)).statusCode,
  ).toBe(409);
  expect((await detail(root.id)).thread).toMatchObject({
    version: 2,
    archived: true,
    highlighted: true,
    status: "resolved",
  });
});
it("filters rights before totals/pages, rejects malformed and cross-filter cursors and absent targets", async () => {
  const hidden = {
    id: randomUUID(),
    processId: privateProcess,
    elementId: null,
    content: "Hidden secret",
  };
  expect((await req("/feedbacks", "POST", hidden)).statusCode).toBe(200);
  const response = await req("/feedbacks?limit=1", "GET", undefined, users[1]!);
  expect(response.statusCode, response.body).toBe(200);
  const page = feedbackPageSchema.parse(response.json());
  expect(page.items).toHaveLength(1);
  expect(page.nextCursor).toBeTruthy();
  expect(page.items[0]!.processId).toBe(processId);
  const next = await req(
    `/feedbacks?limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`,
    "GET",
    undefined,
    users[1]!,
  );
  expect(next.statusCode, next.body).toBe(200);
  expect(next.json().items[0].id).not.toBe(page.items[0]!.id);
  expect(
    (
      await req(
        `/feedbacks?status=new&limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`,
      )
    ).statusCode,
  ).toBe(400);
  expect((await req("/feedbacks?cursor=invalid")).statusCode).toBe(400);
  expect((await req("/feedbacks?limit=500")).statusCode).toBe(400);
  expect(
    (await req(`/feedbacks/${hidden.id}`, "GET", undefined, users[1]!))
      .statusCode,
  ).toBeGreaterThanOrEqual(403);
  expect(
    (
      await req("/feedbacks", "POST", {
        id: randomUUID(),
        processId,
        elementId: "absent",
        content: "No target",
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await req(
        `/feedbacks/${page.items[0]!.id}`,
        "GET",
        undefined,
        users[2]!,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await req("/feedbacks", "POST", {
        id: randomUUID(),
        processId,
        elementId: null,
        content: "  ",
      })
    ).statusCode,
  ).toBe(400);
});
it("bounds corpus, preserves unclassified sentiment and saves a separate source without affecting v1 reports", async () => {
  const response = await req("/feedback-reports/preview", "POST", {
    processId,
  });
  expect(response.statusCode, response.body).toBe(200);
  const preview = feedbackReportPreviewSchema.parse(response.json());
  expect(preview.total).toBeGreaterThan(0);
  expect(
    preview.verbatims.every(
      (v) => v.sentiment === "unknown" && v.weight === 1 && v.team === "",
    ),
  ).toBe(true);
  const key = randomUUID();
  const input = {
    recipe: {
      schemaVersion: 2,
      source: "feedback",
      viewType: "verbatim-cloud",
      name: "Terrain",
      query: { processId },
    },
    visibility: "organization",
    expectedVersion: null,
  };
  const saved = await req(`/feedback-reports/${key}`, "PUT", input);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().version).toBe(1);
  expect(
    (await req("/feedback-reports", "GET", undefined, users[1]!))
      .json()
      .reports.some((r: { id: string }) => r.id === key),
  ).toBe(true);
  expect(
    (
      await req(
        `/feedback-reports/${key}`,
        "PUT",
        { ...input, expectedVersion: 1 },
        users[1]!,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await req(`/feedback-reports/${key}`, "DELETE", { expectedVersion: 1 }))
      .statusCode,
  ).toBe(200);
});
it("serializes deletion against replies and keeps idempotence after a message was deleted", async () => {
  const root = await create("Effacement");
  const results = await Promise.all([
    req(
      `/feedbacks/${root.id}/messages/${root.id}`,
      "DELETE",
      undefined,
      users[1]!,
    ),
    req(
      `/feedbacks/${root.id}/replies`,
      "POST",
      { id: randomUUID(), parentId: root.id, content: "Concurrent" },
      users[1]!,
    ),
  ]);
  expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
  const removed = await create("Message supprimable");
  expect(
    (
      await req(
        `/feedbacks/${removed.id}/messages/${removed.id}`,
        "DELETE",
        undefined,
        users[1]!,
      )
    ).statusCode,
  ).toBe(200);
  expect((await req("/feedbacks", "POST", removed, users[1]!)).json()).toEqual({
    id: removed.id,
  });
  expect((await req(`/feedbacks/${removed.id}`)).statusCode).toBe(404);
});
it("paginates a large nested conversation without mixing another thread and rejects incomplete analytical corpora", async () => {
  const root = await create("Grand fil");
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO feedback_messages(org_id,id,thread_id,process_id,parent_id,author_id,author_name,content,fingerprint) SELECT $1,gen_random_uuid(),$2,$3,$2,$4,'Auteur de recette','Réponse paginée',repeat('d',64) FROM generate_series(1,120)",
      [org, root.id, processId, users[0]!.user.id],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  const first = await detail(root.id);
  expect(first.messages).toHaveLength(50);
  expect(first.thread.replyCount).toBe(120);
  expect(first.nextCursor).toBeTruthy();
  const next = await req(
    `/feedbacks/${root.id}?cursor=${encodeURIComponent(first.nextCursor!)}`,
  );
  expect(next.statusCode, next.body).toBe(200);
  const second = feedbackDetailSchema.parse(next.json());
  expect(second.messages).toHaveLength(50);
  expect(
    second.messages.some((m) => first.messages.some((old) => old.id === m.id)),
  ).toBe(false);
  const third = await req(
    `/feedbacks/${root.id}?cursor=${encodeURIComponent(second.nextCursor!)}`,
  );
  expect(third.statusCode).toBe(200);
  expect(third.json().messages).toHaveLength(21);
  expect(third.json().nextCursor).toBeNull();
  const large = await admin.connect();
  try {
    await large.query("BEGIN");
    await large.query(
      "INSERT INTO feedback_threads(org_id,id,process_id,element_id,element_label) SELECT $1,gen_random_uuid(),$2,'node-a','Réception' FROM generate_series(1,501)",
      [org, processId],
    );
    await large.query(
      "INSERT INTO feedback_messages(org_id,id,thread_id,process_id,parent_id,author_id,author_name,content,fingerprint) SELECT f.org_id,f.id,f.id,f.process_id,NULL,$3,'Corpus fictif','Un retour de recette volumineuse',repeat('e',64) FROM feedback_threads f WHERE f.org_id=$1 AND f.process_id=$2 AND NOT EXISTS(SELECT 1 FROM feedback_messages m WHERE m.org_id=f.org_id AND m.id=f.id)",
      [org, processId, users[0]!.user.id],
    );
    await large.query("COMMIT");
  } catch (e) {
    await large.query("ROLLBACK");
    throw e;
  } finally {
    large.release();
  }
  const refused = await req("/feedback-reports/preview", "POST", { processId });
  expect(refused.statusCode, refused.body).toBe(413);
  expect(refused.json().error).toBe("FEEDBACK_SCOPE_TOO_LARGE");
  const exact = await req("/feedback-reports/preview", "POST", {
    processId,
    search: "Grand fil",
    includeReplies: true,
  });
  expect(exact.statusCode, exact.body).toBe(200);
  expect(exact.json().total).toBe(121);
}, 30000);
it("revocation clears direct access, summaries, corpus, and the database runtime RLS", async () => {
  const root = await create("Avant révocation");
  const grants = (await req(`/processes/${processId}/permissions`)).json()
    .permissions;
  const grant = grants.find(
    (g: { userId: string }) => g.userId === users[1]!.user.id,
  );
  expect(
    (await req(`/processes/${processId}/permissions/${grant.id}`, "DELETE"))
      .statusCode,
  ).toBe(200);
  for (const path of [
    `/feedbacks/${root.id}`,
    `/processes/${processId}/feedback-summary`,
  ])
    expect(
      (await req(path, "GET", undefined, users[1]!)).statusCode,
    ).toBeGreaterThanOrEqual(403);
  const corpus = await req(
    "/feedback-reports/preview",
    "POST",
    { processId },
    users[1]!,
  );
  expect(corpus.statusCode).toBe(403);
  await database.transaction(users[1]!.user.id, org, async (sql) => {
    expect(
      (
        await sql.query("SELECT id FROM feedback_threads WHERE org_id=$1", [
          org,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await sql.query("SELECT id FROM feedback_messages WHERE org_id=$1", [
          org,
        ])
      ).rows,
    ).toHaveLength(0);
  });
});
